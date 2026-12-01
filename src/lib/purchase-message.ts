/**
 * What to say when sending somebody their copy of a purchase.
 *
 * Kept away from the component because the words are the part that can
 * be wrong in a way the seller notices. They are reading this on their
 * phone, minutes after handing over a watch, and it has to tell them
 * what was bought, for how much, and that the paperwork is attached.
 */

export interface PurchaseMessage {
  invoiceNo: string | null
  sellerName: string
  /** One line per watch: "Rolex 116503 SN: T1234567". */
  lines: string[]
  /** The total, already formatted — "210,000 AED". */
  total: string
  businessName: string
}

/**
 * The message, in the order somebody reads it.
 *
 * No greeting beyond their name: a message that opens with a paragraph
 * of pleasantries is one somebody scrolls past to find the number, and
 * the number is the point.
 */
export function purchaseMessage(data: PurchaseMessage): string {
  const parts: string[] = []
  parts.push(data.sellerName ? `Hello ${data.sellerName},` : 'Hello,')
  parts.push('')
  parts.push(
    data.invoiceNo
      ? `Here is your copy of invoice ${data.invoiceNo} from ${data.businessName}.`
      : `Here is your copy of the purchase from ${data.businessName}.`,
  )
  parts.push('')
  for (const line of data.lines) parts.push(line)
  parts.push('')
  parts.push(`Total: ${data.total}`)
  return parts.join('\n')
}

/**
 * A phone number as `wa.me` wants it: digits, no plus, no spaces.
 *
 * Returns null where there is nothing usable, so the caller offers the
 * share sheet instead of opening a chat with nobody in it. A number too
 * short to be one is treated as absent rather than dialled — the same
 * rule the customer book matches on.
 */
export function whatsappNumber(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length < 7) return null
  // A UAE number written 050… is 97150… abroad, and WhatsApp needs the
  // country. Only this one, because it is the only one this business can
  // assume: anything else already carries its own code or cannot be
  // guessed at without getting it wrong.
  if (digits.startsWith('0') && digits.length === 10) return `971${digits.slice(1)}`
  return digits
}

/** The chat, opened on them, with the message already typed. */
export function whatsappLink(phone: string | null | undefined, message: string): string {
  const number = whatsappNumber(phone)
  const text = encodeURIComponent(message)
  return number ? `https://wa.me/${number}?text=${text}` : `https://wa.me/?text=${text}`
}

/** What the file is called when it lands on somebody's phone. */
export function invoiceFilename(invoiceNo: string | null): string {
  return `purchase-invoice-${invoiceNo ?? 'copy'}.pdf`
}
