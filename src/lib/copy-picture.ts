/**
 * Put the note and a photograph on the clipboard together, so one paste
 * into a chat arrives as a picture with the words underneath it.
 *
 * Alex: "Copy into group still doesn't paste into WhatsApp with images
 * attached."
 *
 * It could not, because the button only ever wrote text. It can now,
 * within limits that are the browser's and not ours. Each of these was
 * put to a real Chromium rather than taken on trust:
 *
 *  - `text/plain` and `image/png` in ONE `ClipboardItem`: allowed, and a
 *    single paste delivers both — `clipboardData.files` holds the
 *    picture and `getData('text/plain')` holds the note, which is
 *    exactly the pair WhatsApp reads to attach an image with a caption.
 *  - Two `ClipboardItem`s: "Support for multiple ClipboardItems is not
 *    implemented". So one picture per copy, and more than one is a
 *    second press rather than a second file.
 *  - `image/jpeg`: "Type image/jpeg not supported on write". Our
 *    photographs are JPEG, so every one goes through a canvas and comes
 *    out PNG.
 *  - `application/pdf`: "Type application/pdf not supported on write".
 *    The invoice can never ride a clipboard, by anybody, which is why
 *    there is a second button that downloads it.
 */

export type CopyOutcome =
  /** The note and the picture, both on the clipboard, one paste. */
  | 'with-picture'
  /** The words went; the picture could not, or there was none. */
  | 'words-only'
  /** Nothing went. The caller shows the note to be copied by hand. */
  | 'failed'

/**
 * The same photograph as a PNG, because a clipboard will not take JPEG.
 *
 * Drawn through a canvas, which is lossless out of a decoded image and
 * is the only route a browser gives us. A PNG already is one, so it is
 * handed back untouched rather than re-encoded for nothing.
 */
async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob

  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no 2d context')
  context.drawImage(bitmap, 0, 0)
  bitmap.close()

  const png = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png')
  })
  if (!png) throw new Error('could not encode the photograph')
  return png
}

/**
 * Write a picture, the note, or both.
 *
 * Either may be null, and which are set is the caller's choice of what
 * this press is for: the note with the lead photograph, so one paste is
 * the whole update, and then a photograph on its own, so the next paste
 * is one more picture and not the same caption again.
 *
 * The `ClipboardItem` is handed a promise rather than a blob, which is
 * what lets the fetch and the canvas work happen after the call: Safari
 * counts the user's gesture as spent the moment anything is awaited
 * before `write`, and a button that works on Chrome and not on an
 * iPhone is no use to somebody standing in a shop.
 */
export async function copyWithPicture(
  text: string | null,
  imageUrl: string | null,
): Promise<CopyOutcome> {
  const clipboard = navigator.clipboard as Clipboard | undefined
  const canWriteFiles = typeof ClipboardItem !== 'undefined' && !!clipboard?.write

  if (imageUrl && canWriteFiles) {
    try {
      const picture = (async () => {
        const response = await fetch(imageUrl)
        if (!response.ok) throw new Error(`photograph ${response.status}`)
        return asPng(await response.blob())
      })()

      await clipboard.write([new ClipboardItem(text === null
        ? { 'image/png': picture }
        : { 'text/plain': text, 'image/png': picture })])
      return 'with-picture'
    } catch {
      // Fall through to the words. Half of it is better than none of it.
    }
  }

  if (text === null) return 'failed'
  const { copyText } = await import('./copy-text')
  return (await copyText(text)) ? 'words-only' : 'failed'
}
