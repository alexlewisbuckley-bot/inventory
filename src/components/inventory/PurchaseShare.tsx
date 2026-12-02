'use client'
import { useState } from 'react'
import { Copy, Send } from 'lucide-react'
import { Button, useToast } from '@/components/ui'
import { invoiceFilename, whatsappLink } from '@/lib/purchase-message'
import { copyWithPicture } from '@/lib/copy-picture'
import { buildPurchaseCard, type CardInput } from '@/lib/purchase-card'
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
 * Two buttons, because they are two acts. Copy draws the whole purchase
 * as one picture — the photographs, the invoice and the seller's ID —
 * and puts it on the clipboard, so one press and one paste is the whole
 * update. Send opens WhatsApp with the note typed and the real PDF
 * downloaded, which is the accounts' copy and not the group's.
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
export function PurchaseShare({
  purchaseId, invoiceNo, message, selfBilled, imageIds, hasIdentity, card,
}: {
  purchaseId: string
  invoiceNo: string | null
  message: string
  /** False where the seller invoiced us: there is no document of ours. */
  selfBilled: boolean
  /** Photographs filed against the watches on this purchase. */
  imageIds: string[]
  /** Whether the seller has an identity document on their record. */
  hasIdentity: boolean
  /** Everything the card is drawn from. */
  card: CardInput
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [fallback, setFallback] = useState(false)
  const pictures = imageIds.length

  const copy = async () => {
    /*
     * One press, one paste, everything on it.
     *
     * Alex: "It should be a copy of the ID, the invoice and the text
     * ... it shouldn't be a multi step process one click and one
     * paste." A clipboard will not take a PDF and will not take two
     * files, and WhatsApp throws away text that arrives beside a
     * picture — so the only shape that answers that is one picture with
     * all of it drawn on.
     *
     * The note still goes as text underneath, which costs nothing and
     * means a second paste into the caption box gets the words back for
     * anybody who wants them searchable.
     */
    const outcome = await copyWithPicture(message, () => buildPurchaseCard(card))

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

    if (outcome === 'with-picture') {
      const carried = [
        pictures > 0
          ? `${pictures} photograph${pictures === 1 ? '' : 's'}`
          : null,
        'the invoice',
        hasIdentity ? "the seller's ID" : null,
      ].filter(Boolean).join(', ')
      toast.success(
        'The whole purchase is copied, as one picture',
        `Paste it into the chat: ${carried} and the details, on one card.`
        + (hasIdentity ? '' : ' There is no identity document on file, and the card says so.'),
      )
      return
    }

    /*
     * Words only, and why.
     *
     * Alex copied this and asked why the ID and the invoice had not come
     * with it. They can now — unless the browser refuses the picture, in
     * which case saying nothing would put us straight back there.
     */
    toast.success(
      'The note is copied',
      'Words only: your browser would not take the picture. Use Send to the team for the invoice and the photographs.',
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
        Copy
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
