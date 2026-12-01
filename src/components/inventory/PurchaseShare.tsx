'use client'
import { useState } from 'react'
import { Copy, Send } from 'lucide-react'
import { Button, useToast } from '@/components/ui'
import { invoiceFilename, whatsappLink } from '@/lib/purchase-message'
import { copyWithPicture } from '@/lib/copy-picture'
import { Modal } from '@/components/ui'

/**
 * Tell the team a watch came in, with the paperwork on the message.
 *
 * Alex: "The copy and share functionality should be for our internal
 * teams to get updates on each purchases with all information necessary
 * and ID attachment and document attachment."
 *
 * So the message is the whole purchase and the attachments are the
 * evidence: the self-billing invoice, which already carries the seller's
 * identity document as its second page, and the photographs filed
 * against the watches.
 *
 * Two buttons, because they are two acts. Copy puts the note and a
 * photograph on the clipboard, so one paste into the group arrives as a
 * picture with the words under it. Send opens WhatsApp with the note
 * typed and the paperwork fetched, which is the accounts' copy.
 *
 * What a web page can do with WhatsApp is fixed, and the difference
 * decides the design:
 *
 *  - On a phone, `navigator.share` hands the files and the text to the
 *    share sheet. One tap, pick the group, sent, documents and all.
 *  - On a laptop there is no such thing, and no site can attach a file
 *    to a chat. So the files download and the chat opens with the note
 *    typed, and they are dragged in — one drag more than anybody would
 *    like, and the floor.
 *
 * A group cannot be addressed by a link, by anybody, so neither path can
 * send this anywhere by itself. A person always picks the destination,
 * which is what makes it safe to put an identity document on it.
 */
export function PurchaseShare({ purchaseId, invoiceNo, message, selfBilled, imageIds }: {
  purchaseId: string
  invoiceNo: string | null
  message: string
  /** False where the seller invoiced us: there is no document of ours. */
  selfBilled: boolean
  /** Photographs filed against the watches on this purchase. */
  imageIds: string[]
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [fallback, setFallback] = useState(false)
  /*
   * Which photograph the next press carries.
   *
   * A clipboard holds one picture — Chromium refuses a second
   * `ClipboardItem` outright — so several photographs are several
   * presses, and the button says which one is next rather than keeping
   * it to itself. 0 is the note and the lead photograph together;
   * after the last it comes back round to that.
   */
  const [step, setStep] = useState(0)

  const pictures = imageIds.length
  /** What the next press will put on the clipboard, said on the button. */
  const copyLabel = step === 0 || pictures === 0
    ? 'Copy'
    : `Copy photo ${step + 1} of ${pictures}`

  const copy = async () => {
    /*
     * The first press is the update: the note, and the photograph with
     * it so the paste arrives as a picture captioned by the words. The
     * ones after it are one more picture each, without the caption
     * again.
     */
    const leading = step === 0
    const url = pictures > 0 ? `/api/images/${imageIds[step]}` : null
    const outcome = await copyWithPicture(leading ? message : null, url)

    if (outcome === 'failed') {
      /*
       * Never a dead end.
       *
       * A browser that will not let a page touch the clipboard is a
       * browser somebody is still standing in front of, and the note is
       * the thing they came for. So it goes on screen, selected, for
       * them to copy the way they always could.
       */
      setFallback(true)
      return
    }

    const next = pictures > 0 ? (step + 1) % pictures : 0
    setStep(next)

    if (outcome === 'with-picture') {
      /*
       * Said plainly, because the limit is not guessable and the user
       * hit it: one picture goes per copy, so the rest are more presses
       * and the invoice is not on this road at all.
       */
      toast.success(
        leading
          ? 'The note and the first photograph are copied'
          : `Photograph ${step + 1} of ${pictures} is copied`,
        next === 0
          ? 'Paste it into the chat. Use Send to the team for the invoice: a clipboard will not take a PDF.'
          : `Paste it into the chat, then press Copy again for photograph ${next + 1} of ${pictures}`
          + ' — a clipboard holds one picture at a time.',
      )
      return
    }

    /*
     * Words only, and which of the two reasons it was.
     *
     * Alex copied this and asked why the ID and the invoice had not come
     * with it. The invoice never can — no browser will put a PDF on a
     * clipboard in a form WhatsApp accepts — and the only way anybody
     * learns that is if this says so.
     */
    toast.success(
      'The note is copied',
      pictures > 0
        ? 'Words only: your browser would not take the photograph. Use Send to the team for the pictures and the invoice.'
        : selfBilled
          ? 'Words only — use Send to the team to include the invoice.'
          : 'Words only. There is no invoice or photograph on this purchase.',
    )
  }

  /**
   * Everything worth sending, fetched as files.
   *
   * One failure does not stop the rest: a message with the invoice and
   * no photographs is still the update, and a message with nothing
   * attached still says a watch came in.
   */
  const gather = async (): Promise<File[]> => {
    const files: File[] = []

    if (selfBilled) {
      const response = await fetch(`/api/purchases/${purchaseId}/invoice`).catch(() => null)
      if (response?.ok) {
        files.push(new File([await response.blob()], invoiceFilename(invoiceNo), {
          type: 'application/pdf',
        }))
      }
    }

    // Capped, because a share sheet handed thirty photographs is a share
    // sheet somebody closes.
    for (const [index, id] of imageIds.slice(0, 6).entries()) {
      const response = await fetch(`/api/images/${id}`).catch(() => null)
      if (!response?.ok) continue
      const blob = await response.blob()
      const extension = blob.type.split('/')[1] ?? 'jpg'
      files.push(new File([blob], `watch-${index + 1}.${extension}`, { type: blob.type }))
    }

    return files
  }

  const send = async () => {
    setBusy(true)
    /*
     * The tab is opened now, before anything is fetched.
     *
     * A browser only lets a page open a window while it still counts as
     * a response to the click, and gathering the invoice and the
     * photographs takes several network round trips — so by the time
     * the old code called `window.open`, the gesture had expired and
     * the popup blocker ate it without a word. The files downloaded and
     * no chat ever appeared.
     *
     * So the window is claimed up front and pointed at WhatsApp once
     * there is something to point it at. Null means the blocker refused
     * even this, which is worth saying out loud rather than silently
     * doing nothing.
     */
    const chat = typeof window !== 'undefined'
      ? window.open('', '_blank')
      : null

    try {
      const files = await gather()

      const sharer = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean
        share?: (data: ShareData) => Promise<void>
      }
      if (files.length > 0 && sharer.share && sharer.canShare?.({ files })) {
        // The share sheet is the whole job; the tab claimed above is not
        // needed and a blank window left open is litter.
        chat?.close()
        await sharer.share({ files, text: message })
        return
      }

      /*
       * No share sheet: the files download and the chat opens.
       *
       * In that order, so they are already waiting by the time the chat
       * is open — the alternative is somebody typing a message and then
       * going to look for the attachments.
       */
      for (const file of files) {
        const url = URL.createObjectURL(file)
        const link = document.createElement('a')
        link.href = url
        link.download = file.name
        link.click()
        URL.revokeObjectURL(url)
      }
      if (chat) {
        /*
         * Cut the handle before sending it anywhere.
         *
         * `noopener` cannot be used here: with it, `window.open`
         * returns null by specification, so the window could never be
         * pointed at anything — which is exactly how the first version
         * of this fix opened a blank tab and then reported that the
         * browser had blocked it. Clearing `opener` by hand gives the
         * same protection against the new page reaching back into this
         * one.
         */
        chat.opener = null
        chat.location.href = whatsappLink(message)
      }

      if (!chat) {
        toast.error(
          'Your browser blocked the WhatsApp window',
          files.length > 0
            ? 'The files have downloaded. Allow pop-ups for this site, then press Send again.'
            : 'Allow pop-ups for this site, then press Send again.',
        )
        return
      }
      toast.success(
        files.length > 0
          ? `${files.length} file${files.length === 1 ? '' : 's'} downloaded`
          : 'WhatsApp opened',
        files.length > 0
          ? 'Drag them into the chat that just opened — a browser cannot attach them for you.'
          : 'Nothing was attached: there is no invoice or photograph on this purchase.',
      )
    } catch (error) {
      chat?.close()
      // Somebody backing out of the share sheet has not hit an error.
      if ((error as Error)?.name === 'AbortError') return
      toast.error('That could not be sent', 'Open the invoice and send it by hand.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {/*
        * The note itself, when the clipboard is not available.
        *
        * Opened already selected, so it is one keystroke from copied —
        * which is what the button promised and could not deliver.
        */}
      {fallback && (
        <Modal
          open
          onClose={() => setFallback(false)}
          title="Copy this"
          description="Your browser would not let the page use the clipboard, so here it is to copy by hand."
          size="md"
        >
          <textarea
            readOnly
            rows={16}
            value={message}
            ref={(node) => node?.select()}
            className="w-full rounded-md border border-line-subtle bg-surface-subtle p-3 font-mono text-caption text-content-primary"
          />
        </Modal>
      )}

      <Button variant="ghost" size="sm" icon={<Copy className="h-4 w-4" />} onClick={copy}>
        {copyLabel}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        icon={<Send className="h-4 w-4" />}
        loading={busy}
        onClick={send}
      >
        Send to the team
      </Button>
    </>
  )
}
