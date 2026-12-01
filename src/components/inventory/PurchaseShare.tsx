'use client'
import { useState } from 'react'
import { Copy, Send } from 'lucide-react'
import { Button, useToast } from '@/components/ui'
import { invoiceFilename, whatsappLink, whatsappNumber } from '@/lib/purchase-message'

/**
 * Give the seller their copy, without leaving the page.
 *
 * The purchase flow was written to end in a document — the invoice with
 * their identity behind it — and then left somebody to find a way of
 * actually handing it over. In Dubai that way is WhatsApp.
 *
 * Two buttons, because they are two different acts. Copy puts the words
 * on the clipboard for whoever is already in a chat. Send opens the
 * chat, on the seller where their number is known.
 *
 * What a web page can do with WhatsApp is fixed and worth being plain
 * about, because the difference decides the design:
 *
 *  - On a phone, `navigator.share` can hand the PDF itself to the share
 *    sheet with the message as its text. One tap, pick the chat, sent.
 *  - On a laptop there is no such thing. WhatsApp is not a share target
 *    and no site can attach a file to a chat. So the invoice downloads,
 *    the chat opens with the message already typed, and the file is
 *    dragged in — which is one drag more than anybody would like and is
 *    the floor.
 *
 * The document carries somebody's identity paper, so neither path ever
 * sends it anywhere by itself: both end in a person choosing the chat.
 */
export function PurchaseShare({ purchaseId, invoiceNo, phone, message, selfBilled }: {
  purchaseId: string
  invoiceNo: string | null
  /** The seller's number, for opening the chat on them. */
  phone: string | null
  message: string
  /** False where the seller invoiced us: there is no document of ours to send. */
  selfBilled: boolean
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message)
      toast.success('Copied', 'Paste it into the chat.')
    } catch {
      toast.error('Could not copy that', 'Select the text and copy it by hand.')
    }
  }

  const send = async () => {
    setBusy(true)
    try {
      /*
       * The document first, because it is the thing being sent.
       *
       * Fetched rather than linked so the same bytes can go to the share
       * sheet on a phone and to the downloads folder on a laptop.
       */
      let file: File | null = null
      if (selfBilled) {
        const response = await fetch(`/api/purchases/${purchaseId}/invoice`)
        if (response.ok) {
          const blob = await response.blob()
          file = new File([blob], invoiceFilename(invoiceNo), { type: 'application/pdf' })
        }
      }

      const sharer = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean
        share?: (data: ShareData) => Promise<void>
      }
      if (file && sharer.share && sharer.canShare?.({ files: [file] })) {
        await sharer.share({ files: [file], text: message })
        return
      }

      /*
       * No share sheet: download the invoice and open the chat.
       *
       * Both, and in that order, so the file is already waiting by the
       * time the chat has opened — the alternative is somebody typing a
       * message and then going to look for the attachment.
       */
      if (file) {
        const url = URL.createObjectURL(file)
        const link = document.createElement('a')
        link.href = url
        link.download = file.name
        link.click()
        URL.revokeObjectURL(url)
      }
      window.open(whatsappLink(phone, message), '_blank', 'noopener')
      if (file) {
        toast.success(
          'The invoice has downloaded',
          'Drag it into the chat that just opened — a browser cannot attach it for you.',
        )
      }
    } catch (error) {
      // A share the person cancelled is not a failure and must not be
      // reported as one.
      if ((error as Error)?.name === 'AbortError') return
      toast.error('That could not be sent', 'Open the invoice and send it by hand.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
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
        {/* Said plainly where there is nobody to open it on, so nobody
            presses it expecting the seller's chat and gets a picker. */}
        {whatsappNumber(phone) ? 'Send on WhatsApp' : 'Share on WhatsApp'}
      </Button>
    </>
  )
}
