/**
 * The internal note that goes out when the business buys a watch.
 *
 * Alex: "The copy and share functionality should be for our internal
 * teams to get updates on each purchases with all information necessary
 * and ID attachment and document attachment."
 *
 * So this is not the seller's receipt. It is the message somebody on the
 * team reads in a group on their phone, and the test of it is whether
 * they can answer the questions that get asked next — what came in, what
 * it cost, who it came from and whether the paperwork is there — without
 * opening anything.
 *
 * It carries the seller's identity number and address, because that is
 * what "all information necessary" means for a dealer who has to be able
 * to account for a second-hand purchase. It is an internal message, and
 * every path that sends it ends in a person choosing the group.
 */

export interface BriefLine {
  /** "Richard Mille RM72-01", as the stock book says it. */
  description: string
  serial: string | null
  /** Already formatted — "306,500 AED". */
  amount: string
}

export interface PurchaseBrief {
  invoiceNo: string | null
  invoiceDate: string
  lines: BriefLine[]
  /** The whole purchase, formatted. */
  total: string
  paymentMethod: string
  vatScheme: string
  selfBilled: boolean
  /** Their invoice number, where they invoiced us instead. */
  supplierInvoiceNo: string | null
  sellerName: string
  sellerKind: 'INDIVIDUAL' | 'COMPANY' | string
  address: string | null
  phone: string | null
  email: string | null
  idKind: string | null
  idNumber: string | null
  idExpiresOn: string | null
  tradeLicence: string | null
  taxNumber: string | null
  recordedBy: string | null
  /** What is attached to the message, named so a reader can tell. */
  attachments: string[]
}

/** A line with nothing in it is left out rather than printed empty. */
function say(label: string, value: string | null | undefined): string | null {
  const text = value?.trim()
  return text ? `${label}: ${text}` : null
}

/**
 * The note, in the order somebody reads it on a phone.
 *
 * Stock first, because that is what the next message in the group will
 * be about. Then the money, then who it came from, then the paperwork.
 */
export function purchaseBrief(data: PurchaseBrief): string {
  const parts: (string | null)[] = []

  parts.push(data.invoiceNo ? `PURCHASE · Invoice ${data.invoiceNo}` : 'PURCHASE')
  parts.push(data.invoiceDate)
  parts.push('')

  for (const line of data.lines) {
    /*
     * No stock number. Alex asked for it off: it is ours, not the
     * watch's, and the people reading this in a group identify a piece
     * by its reference and serial — which is also what they can check
     * against the thing in front of them.
     */
    parts.push(line.description)
    parts.push(say('  Serial', line.serial))
    // Only where there are several: on one watch the line price is the
    // total and saying it twice reads like a mistake.
    if (data.lines.length > 1) parts.push(`  ${line.amount}`)
  }

  parts.push('')
  parts.push(`Paid: ${data.total} · ${data.paymentMethod}`)
  parts.push(`VAT: ${data.vatScheme}`)
  parts.push(data.selfBilled
    ? 'Invoice: self-billed by us'
    : say('Invoice', data.supplierInvoiceNo ? `theirs, ${data.supplierInvoiceNo}` : 'theirs'))

  parts.push('')
  parts.push(`Bought from: ${data.sellerName}${data.sellerKind === 'COMPANY' ? ' (company)' : ''}`)
  parts.push(say('Address', data.address))
  parts.push(say('Phone', data.phone))
  parts.push(say('Email', data.email))
  parts.push(say(data.idKind?.trim() || 'ID', data.idNumber
    ? `${data.idNumber}${data.idExpiresOn ? ` (expires ${data.idExpiresOn})` : ''}`
    : null))
  parts.push(say('Trade licence', data.tradeLicence))
  parts.push(say('TRN', data.taxNumber))

  parts.push('')
  parts.push(say('Recorded by', data.recordedBy))
  /*
   * "On file", not "Attached".
   *
   * Alex copied this note and asked why the ID and the invoice had not
   * come with it. They had not, because a clipboard carries one thing —
   * but the note said "Attached", so the question was the note's fault.
   *
   * The same string goes out by both buttons, so it cannot claim
   * anything about the message it is on. What it can say is what
   * paperwork the purchase has, which is true either way and is the
   * thing the team actually wants to know: an entry with no ID behind it
   * reads as one.
   */
  parts.push(data.attachments.length > 0
    ? `On file: ${data.attachments.join(', ')}`
    : 'Nothing on file — no invoice or photographs on this purchase.')

  return parts.filter((line) => line !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * A phone number as `wa.me` wants it: digits, no plus, no spaces.
 *
 * Returns null where there is nothing usable, so the caller offers the
 * picker instead of opening a chat with nobody in it. A number too short
 * to be one is treated as absent rather than dialled.
 */
export function whatsappNumber(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length < 7) return null
  // A UAE number written 050… is 97150… abroad, and WhatsApp needs the
  // country. Only this one, because it is the only one this business can
  // assume: anything else already carries its own code.
  if (digits.startsWith('0') && digits.length === 10) return `971${digits.slice(1)}`
  return digits
}

/**
 * WhatsApp, with the note already typed.
 *
 * No number by default: this goes to a team group, and a group cannot be
 * addressed by any link — the picker is the only way in.
 */
export function whatsappLink(message: string, phone?: string | null): string {
  const number = whatsappNumber(phone)
  const text = encodeURIComponent(message)
  return number ? `https://wa.me/${number}?text=${text}` : `https://wa.me/?text=${text}`
}

/** What the file is called when it lands on somebody's phone. */
export function invoiceFilename(invoiceNo: string | null): string {
  return `purchase-invoice-${invoiceNo ?? 'copy'}.pdf`
}
