/**
 * One picture with the whole purchase on it: the purchase card.
 *
 * Alex: "It should be a copy of the ID, the invoice and the text ...
 * it shouldn't be a multi step process one click and one paste."
 *
 * Every other shape of this was tried and the browser refused it. Asked
 * of a real Chromium, in a real page:
 *
 *   application/pdf on the clipboard   "not supported on write"
 *   two files on the clipboard         "not implemented"
 *   text and a picture together        written, and both survive a paste
 *
 * That last one looked like the answer until WhatsApp was handed one:
 * it takes the picture and throws the words away, which is the empty
 * caption box Alex photographed.
 *
 * So if it must be one click and one paste, it must be one picture, and
 * everything has to be drawn onto it — the note, the photographs, the
 * invoice and the seller's ID. That is what this draws. The clipboard
 * still carries the note as text underneath, so a second paste into the
 * caption box gets the words back for anybody who wants them searchable.
 *
 * A4 scaled into a chat is unreadable on a phone, so this is not a
 * photograph of the invoice: it is the invoice set out again at a width
 * somebody can actually read in a group.
 */

export interface CardLine {
  description: string
  serial: string | null
  amount: string
}

export interface CardInput {
  /** "Invoice 81", or "Purchase" where there is no number yet. */
  title: string
  invoiceDate: string
  sellerName: string
  /** Address, phone, email, ID number — whatever is on the record. */
  sellerDetail: string[]
  lines: CardLine[]
  total: string
  /** "Bank transfer · Margin scheme · Self-billed by us" */
  terms: string[]
  recordedBy: string | null
  /** Photographs of the watches, in order. */
  photoUrls: string[]
  /** The seller's identity document, where one is on file. */
  identityUrl: string | null
}

const WIDTH = 1080
const MARGIN = 56
const CONTENT = WIDTH - MARGIN * 2
const INK = '#111111'
const QUIET = '#6b6b6b'
const RULE = '#dcdcdc'

/** At most this many photographs, so the sheet stays a sheet. */
const PHOTO_LIMIT = 4

/**
 * An image, or null where it would not load.
 *
 * Never throws: a photograph that will not decode — a HEIC somebody's
 * phone produced, a document that has gone missing — must not take the
 * whole sheet down with it. The sheet says what is absent instead.
 */
async function load(url: string): Promise<HTMLImageElement | null> {
  try {
    const response = await fetch(url)
    if (!response.ok) return null
    const blob = await response.blob()
    const image = new Image()
    const object = URL.createObjectURL(blob)
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve()
        image.onerror = () => reject(new Error('decode'))
        image.src = object
      })
    } finally {
      // Revoked once decoded: the bitmap is already in memory and this
      // is somebody's identity document, not a thing to leave a handle on.
      URL.revokeObjectURL(object)
    }
    return image
  } catch {
    return null
  }
}

/** The height this image takes when drawn across the content width. */
function scaled(image: HTMLImageElement, max: number) {
  const height = (image.height / image.width) * CONTENT
  return Math.min(height, max)
}

/** Text broken to fit the content width, as the lines it will be drawn as. */
function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = []
  for (const paragraph of text.split('\n')) {
    if (paragraph.trim() === '') { out.push(''); continue }
    let line = ''
    for (const word of paragraph.split(' ')) {
      const candidate = line === '' ? word : `${line} ${word}`
      if (context.measureText(candidate).width <= width) { line = candidate; continue }
      if (line !== '') out.push(line)
      line = word
    }
    out.push(line)
  }
  return out
}

/**
 * Draw the sheet and hand back the PNG.
 *
 * PNG because it is the only picture a clipboard will take. Drawn at
 * 1080 across, which is wide enough to read a serial off on a phone and
 * small enough that a chat will not re-compress it into mush.
 */
export async function buildPurchaseCard(input: CardInput): Promise<Blob> {
  const [photos, identity] = await Promise.all([
    Promise.all(input.photoUrls.slice(0, PHOTO_LIMIT).map(load)),
    input.identityUrl ? load(input.identityUrl) : Promise.resolve(null),
  ])
  const pictures = photos.filter((photo): photo is HTMLImageElement => photo !== null)

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no 2d context')

  /*
   * Measured first, drawn second.
   *
   * The height depends on how the seller's address wraps and how tall
   * the photographs are, so the canvas cannot be sized until the layout
   * is known — and resizing a canvas wipes it. So the same walk runs
   * twice: once counting, once drawing.
   */
  const title = '700 46px Inter, system-ui, sans-serif'
  const heading = '600 26px Inter, system-ui, sans-serif'
  const body = '400 27px Inter, system-ui, sans-serif'
  const mono = '400 25px ui-monospace, SFMono-Regular, Menlo, monospace'
  const LINE = 40

  const measure = (font: string, text: string, width = CONTENT) => {
    context.font = font
    return wrap(context, text, width)
  }

  const sellerLines = measure(body, input.sellerDetail.join('\n'))
  const termLines = measure(body, input.terms.join('\n'))

  /*
   * The photographs go across, not down.
   *
   * Stacked at full width they made a card three screens long that you
   * had to scroll past to reach the serial and the price — which are
   * the part somebody is actually checking. Side by side they are a
   * strip you take in at a glance, and the facts start near the top.
   */
  const strip = pictures.length === 0 ? 0 : pictures.length === 1
    ? Math.min(scaled(pictures[0], 520), 520)
    : 340

  let height = MARGIN
  height += 34 + 60 + 44                                   // brand, title, date
  if (strip > 0) height += strip + 40
  height += 28                                             // rule
  height += 42 + input.lines.length * (LINE * 2 + 14)      // "What was bought"
  height += 62                                             // total
  height += 30 + termLines.length * LINE
  height += 70 + sellerLines.length * LINE                 // "Who sold it"
  if (identity) height += 72 + Math.min(scaled(identity, 460), 460)
  else height += 72
  height += 64                                             // footer
  height += MARGIN

  canvas.width = WIDTH
  canvas.height = Math.round(height)

  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.textBaseline = 'alphabetic'

  let y = MARGIN + 26

  context.fillStyle = QUIET
  context.font = heading
  context.letterSpacing = '3px'
  context.fillText('ONE STREET WATCHES', MARGIN, y)
  context.letterSpacing = '0px'
  y += 60

  context.fillStyle = INK
  context.font = title
  context.fillText(input.title, MARGIN, y)
  y += 40

  context.fillStyle = QUIET
  context.font = body
  context.fillText(`${input.invoiceDate} · bought from ${input.sellerName}`, MARGIN, y)
  y += 36

  if (pictures.length === 1) {
    const drawn = Math.min(scaled(pictures[0], 520), 520)
    const width = (pictures[0].width / pictures[0].height) * drawn
    // Centred, because a portrait photograph pinned left looks dropped.
    context.drawImage(pictures[0], MARGIN + (CONTENT - Math.min(width, CONTENT)) / 2, y,
      Math.min(width, CONTENT), drawn)
    y += drawn + 40
  } else if (pictures.length > 1) {
    const gap = 16
    const cell = (CONTENT - gap * (pictures.length - 1)) / pictures.length
    pictures.forEach((photo, index) => {
      /*
       * Cropped to fill its cell rather than letterboxed into it: a row
       * of pictures with different white margins round them reads as a
       * mistake, and a watch photographed square loses nothing from the
       * edges.
       */
      const ratio = Math.max(cell / photo.width, strip / photo.height)
      const sourceWidth = cell / ratio
      const sourceHeight = strip / ratio
      context.drawImage(
        photo,
        (photo.width - sourceWidth) / 2, (photo.height - sourceHeight) / 2,
        sourceWidth, sourceHeight,
        MARGIN + index * (cell + gap), y, cell, strip,
      )
    })
    y += strip + 40
  }

  const rule = () => {
    context.strokeStyle = RULE
    context.lineWidth = 1
    context.beginPath()
    context.moveTo(MARGIN, y)
    context.lineTo(WIDTH - MARGIN, y)
    context.stroke()
    y += 28
  }
  rule()

  const section = (label: string) => {
    context.fillStyle = QUIET
    context.font = heading
    context.letterSpacing = '2px'
    context.fillText(label, MARGIN, y)
    context.letterSpacing = '0px'
    y += 42
  }

  section('WHAT WAS BOUGHT')
  for (const line of input.lines) {
    context.fillStyle = INK
    context.font = '600 30px Inter, system-ui, sans-serif'
    context.fillText(line.description, MARGIN, y)
    context.font = body
    context.textAlign = 'right'
    context.fillText(line.amount, WIDTH - MARGIN, y)
    context.textAlign = 'left'
    y += LINE
    context.fillStyle = QUIET
    context.font = mono
    context.fillText(line.serial ? `Serial ${line.serial}` : 'No serial recorded', MARGIN, y)
    y += LINE + 14
  }

  context.fillStyle = INK
  context.font = '700 34px Inter, system-ui, sans-serif'
  context.fillText('Paid', MARGIN, y)
  context.textAlign = 'right'
  context.fillText(input.total, WIDTH - MARGIN, y)
  context.textAlign = 'left'
  y += 36
  rule()

  context.fillStyle = QUIET
  context.font = body
  for (const line of termLines) { context.fillText(line, MARGIN, y); y += LINE }
  y += 30
  rule()

  section('WHO SOLD IT')
  context.fillStyle = INK
  context.font = body
  for (const line of sellerLines) { context.fillText(line, MARGIN, y); y += LINE }
  y += 30

  if (identity) {
    section('IDENTITY DOCUMENT')
    const drawn = Math.min(scaled(identity, 460), 460)
    const width = (identity.width / identity.height) * drawn
    context.drawImage(identity, MARGIN, y, Math.min(width, CONTENT), drawn)
    y += drawn
  } else {
    /*
     * Said out loud, because a purchase with no identity behind it is
     * the one a dealer has to fix before anybody asks.
     */
    context.fillStyle = '#9a3412'
    context.font = heading
    context.letterSpacing = '2px'
    context.fillText('NO IDENTITY DOCUMENT ON FILE', MARGIN, y)
    context.letterSpacing = '0px'
    y += 42
  }

  y += 28
  context.fillStyle = QUIET
  context.font = mono
  context.fillText(
    input.recordedBy ? `Recorded by ${input.recordedBy}` : 'Recorded on the system',
    MARGIN, y,
  )

  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!png) throw new Error('could not draw the card')
  return png
}
