import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import {
  DOCUMENT_TITLE, bankLines, describeWatch, invoiceDate, invoiceMoney, paymentLine, vatLine,
  type InvoiceData,
} from '@/lib/purchase-invoice'

/**
 * The customer's copy: the invoice, with their identity document behind it.
 *
 * Alex asked for one file rather than two, and the reason is the thing it
 * is for. This document exists to show, years later, that the business
 * bought a particular watch from a particular named person at a stated
 * price. An invoice and an ID that travel separately can be separated; an
 * invoice and an ID in one PDF are one piece of evidence.
 *
 * Drawn rather than rendered from HTML. The alternative was a headless
 * browser, which this application cannot run where it is deployed, and the
 * document is nine lines and a block — a layout engine is not what was
 * missing.
 */

/** A4, in points, which is what pdf-lib measures in. */
const PAGE = { width: 595.28, height: 841.89 }
const MARGIN = 56

/** The blue the seller's name is set in on the attached invoice. */
const NAME_BLUE = rgb(0.23, 0.38, 0.6)
const INK = rgb(0, 0, 0)

/** Where the figures line up, as a fraction of the page's width. */
const AMOUNT_X = PAGE.width * 0.6

export interface Attachment {
  mimeType: string
  bytes: Uint8Array
}

export interface InvoicePdf {
  bytes: Uint8Array
  /**
   * Why the identity document is not in this file, when it is not.
   *
   * Shown to the member of staff, never to the customer. A PDF that
   * apologises on its own second page is worse than one that is simply the
   * invoice — the person who can fix it is the one holding the screen.
   */
  attachmentWarning: string | null
}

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
  underline?: boolean
} = {}): void {
  const { size = 11, font = pen.regular, colour = INK, centred = false, underline = false } = options
  const width = font.widthOfTextAtSize(text, size)
  const x = centred ? (PAGE.width - width) / 2 : options.x ?? MARGIN
  pen.page.drawText(text, { x, y: pen.y, size, font, color: colour })
  if (underline) {
    // pdf-lib has no underline, and the attached invoice underlines five
    // different things, so it is a line two points under the baseline.
    pen.page.drawLine({
      start: { x, y: pen.y - 2 },
      end: { x: x + width, y: pen.y - 2 },
      thickness: 0.75,
      color: colour,
    })
  }
}

/** Move down the page. Named for what it is so the layout reads as prose. */
function down(pen: Pen, points: number): void {
  pen.y -= points
}

/**
 * The wordmark, set rather than embedded.
 *
 * `public/brand/wordmark.svg` is the real thing, and pdf-lib cannot place
 * an SVG. Times is the same kind of face — a high-contrast serif — and the
 * header is two words in capitals, which is where any serif looks most
 * like any other. An approximation that ships beats a rasteriser that does
 * not, and swapping in a PNG of the real wordmark later is three lines.
 */
function header(pen: Pen): void {
  draw(pen, 'ONE STREET', { size: 44, font: pen.serif, centred: true })
  down(pen, 30)
  draw(pen, 'WATCHES', { size: 22, font: pen.serif, centred: true })
  down(pen, 46)
}

function sellerBlock(pen: Pen, data: InvoiceData): void {
  draw(pen, data.sellerName, { size: 18, font: pen.bold, colour: NAME_BLUE, centred: true })
  down(pen, 20)
  for (const line of data.addressLines) {
    draw(pen, line, { size: 12, centred: true })
    down(pen, 16)
  }
  /*
   * A company is identified by its licence, not by a person's document.
   *
   * Printed under the address because that is where a trade invoice
   * carries it, and because a purchase from a business has to be
   * attributable to that business years later.
   */
  for (const line of [data.tradeLicence, data.taxNumber].filter(Boolean)) {
    draw(pen, line as string, { size: 11, centred: true })
    down(pen, 15)
  }
  down(pen, 14)
  draw(pen, DOCUMENT_TITLE, { size: 8.5, font: pen.bold, centred: true, underline: true })
  down(pen, 30)
}

function body(pen: Pen, data: InvoiceData): void {
  draw(pen, 'One Street Watches', { size: 12, font: pen.bold, underline: true })
  down(pen, 34)

  draw(pen, 'INVOICE NO.', { size: 11, font: pen.bold, underline: true })
  draw(pen, data.invoiceNo, { x: MARGIN + 92, size: 11, font: pen.bold })
  down(pen, 56)

  draw(pen, 'DATE OF INVOICE:', { size: 11, font: pen.bold })
  draw(pen, invoiceDate(data.invoiceDate), {
    x: MARGIN + pen.bold.widthOfTextAtSize('DATE OF INVOICE:', 11) + 6,
    size: 11,
  })
  down(pen, 30)

  draw(pen, 'DESCRIPTION', { size: 11, font: pen.bold, underline: true })
  down(pen, 30)

  /*
   * One line per watch, which is what the block was always shaped for.
   *
   * The attached invoice has a DESCRIPTION heading with a Net Amount
   * under it — a layout that has been able to carry several lines all
   * along. The first version printed one and called it the design.
   */
  for (const line of data.lines) {
    draw(pen, describeWatch(line), { size: 11 })
    draw(pen, invoiceMoney(line.amount, data.currency), { x: AMOUNT_X, size: 11 })
    down(pen, 22)
  }
  down(pen, 24)

  draw(pen, 'Net Amount:', { size: 11 })
  draw(pen, invoiceMoney(data.amount, data.currency), { x: AMOUNT_X * 0.72, size: 11 })
  down(pen, 34)

  const vat = vatLine(data.vatScheme)
  if (vat) {
    draw(pen, vat, { size: 11 })
    down(pen, 34)
  }

  const paid = paymentLine(data.paymentMethod)
  if (paid) {
    draw(pen, paid, { size: 11 })
    down(pen, 34)
  }

  draw(pen, 'Amount Due', { size: 11, font: pen.bold, underline: true })
  draw(pen, invoiceMoney(data.amount, data.currency), {
    x: AMOUNT_X * 0.72, size: 11, font: pen.bold, underline: true,
  })
  down(pen, 34)

  const bank = bankLines(data)
  if (bank.length > 0) {
    draw(pen, 'BANK DETAILS', { size: 11, font: pen.bold, underline: true })
    down(pen, 20)
    for (const line of bank) {
      draw(pen, line.label, { size: 11 })
      draw(pen, line.value, { x: MARGIN + 120, size: 11 })
      down(pen, 18)
    }
  }
}

/**
 * Put the identity document behind the invoice.
 *
 * Three cases, and the third is the one worth being careful about. A PDF
 * has its pages copied. A JPEG or a PNG becomes a page of its own, scaled
 * to fit with its proportions kept.
 *
 * Anything else — webp, and above all HEIC, which is what an iPhone takes
 * photographs in — cannot be embedded by any pure-JavaScript writer. It is
 * NOT silently dropped and it does NOT fail the document: the invoice is
 * produced, and the caller is told why the ID is missing so the person
 * holding the screen can re-upload it in a format that travels.
 */
async function attach(pdf: PDFDocument, attachment: Attachment): Promise<string | null> {
  const type = attachment.mimeType.toLowerCase()

  if (type === 'application/pdf') {
    const source = await PDFDocument.load(attachment.bytes)
    const pages = await pdf.copyPages(source, source.getPageIndices())
    for (const page of pages) pdf.addPage(page)
    return null
  }

  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/png') {
    const image = type === 'image/png'
      ? await pdf.embedPng(attachment.bytes)
      : await pdf.embedJpg(attachment.bytes)

    const page = pdf.addPage([PAGE.width, PAGE.height])
    const room = { width: PAGE.width - MARGIN * 2, height: PAGE.height - MARGIN * 2 }
    // Fit inside the margins without distorting it. An identity document
    // stretched to fill a page is harder to read and looks altered.
    const scale = Math.min(room.width / image.width, room.height / image.height, 1)
    const width = image.width * scale
    const height = image.height * scale
    page.drawImage(image, {
      x: (PAGE.width - width) / 2,
      y: (PAGE.height - height) / 2,
      width,
      height,
    })
    return null
  }

  return `The identity document is a ${attachment.mimeType} file, which cannot be placed`
    + ' inside a PDF. The invoice has been produced without it — re-upload the ID as a'
    + ' JPEG, a PNG or a PDF to send them as one file.'
}

export async function buildPurchaseInvoice(
  data: InvoiceData,
  attachment?: Attachment | null,
): Promise<InvoicePdf> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(`Self-billing invoice ${data.invoiceNo}`)
  pdf.setProducer('One Street Watches')

  const page = pdf.addPage([PAGE.width, PAGE.height])
  const pen: Pen = {
    page,
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    serif: await pdf.embedFont(StandardFonts.TimesRoman),
    y: PAGE.height - MARGIN - 40,
  }

  header(pen)
  sellerBlock(pen, data)
  body(pen, data)

  let attachmentWarning: string | null = null
  if (attachment) attachmentWarning = await attach(pdf, attachment)

  return { bytes: await pdf.save(), attachmentWarning }
}
