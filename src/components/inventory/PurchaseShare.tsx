'use client'
import { useState } from 'react'
import { Copy, Send } from 'lucide-react'
import { Button, useToast } from '@/components/ui'
import { invoiceFilename, whatsappLink } from '@/lib/purchase-message'
import { copyText } from '@/lib/copy-text'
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
 * Two buttons, because they are two acts. Copy puts the note on the
 * clipboard for somebody already in the group. Send opens WhatsApp with
 * it typed, and hands over the files where the machine can.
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

  const copy = async () => {
    if (await copyText(message)) {
      toast.success('Copied', 'Paste it into the group.')
      return
    }
    /*
     * Never a dead end.
     *
     * A browser that will not let a page touch the clipboard is a
     * browser somebody is still standing in front of, and the note is
     * the thing they came for. So it goes on screen, selected, for them
     * to copy the way they always could.
     */
    setFallback(true)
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
    try {
      const files = await gather()

      const sharer = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean
        share?: (data: ShareData) => Promise<void>
      }
      if (files.length > 0 && sharer.share && sharer.canShare?.({ files })) {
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
      window.open(whatsappLink(message), '_blank', 'noopener')
      if (files.length > 0) {
        toast.success(
          `${files.length} file${files.length === 1 ? '' : 's'} downloaded`,
          'Drag them into the chat that just opened — a browser cannot attach them for you.',
        )
      }
    } catch (error) {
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
