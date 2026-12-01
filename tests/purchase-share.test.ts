import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  invoiceFilename, purchaseBrief, whatsappLink, whatsappNumber,
} from '@/lib/purchase-message'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

/*
 * Invented throughout. The feature was specified from a real purchase
 * and a real identity document, and this repository is public: nothing
 * off either is here, and nothing off either should ever be added.
 */
const brief = {
  invoiceNo: '81',
  invoiceDate: '01/12/2026',
  lines: [{
    stockNo: 1744,
    description: 'Richard Mille RM72-01',
    serial: 'TEST0001',
    amount: '306,500 AED',
  }],
  total: '306,500 AED',
  paymentMethod: 'Bank transfer',
  vatScheme: 'Margin scheme',
  selfBilled: true,
  supplierInvoiceNo: null,
  sellerName: 'Jordan Fairweather',
  sellerKind: 'INDIVIDUAL',
  address: '22 Example Villas, Dubai, United Arab Emirates',
  phone: '+971 50 123 4567',
  email: 'jordan@example.com',
  idKind: 'Emirates ID',
  idNumber: '784-1990-1234567-1',
  idExpiresOn: '2036-06-18',
  tradeLicence: null,
  taxNumber: null,
  recordedBy: 'Alex Buckley',
  attachments: ['the invoice with their ID', '3 photographs'],
}

describe('the note that goes to the team', () => {
  it('answers what came in, what it cost and who from', () => {
    /*
     * Alex: "for our internal teams to get updates on each purchases
     * with all information necessary". The test of it is whether
     * somebody reading it in a group can answer the next question
     * without opening anything.
     */
    const text = purchaseBrief(brief)
    expect(text).toContain('PURCHASE · Invoice 81')
    expect(text).toContain('Stock 1744 — Richard Mille RM72-01')
    expect(text).toContain('Serial: TEST0001')
    expect(text).toContain('Paid: 306,500 AED · Bank transfer')
    expect(text).toContain('VAT: Margin scheme')
    expect(text).toContain('Bought from: Jordan Fairweather')
    expect(text).toContain('Recorded by: Alex Buckley')
  })

  it('carries the document the purchase was taken against', () => {
    // A dealer has to be able to account for a second-hand purchase, and
    // this is the message that says they can.
    const text = purchaseBrief(brief)
    expect(text).toContain('Emirates ID: 784-1990-1234567-1 (expires 2036-06-18)')
    expect(text).toContain('22 Example Villas, Dubai, United Arab Emirates')
  })

  it('says what is attached, and says when nothing is', () => {
    /*
     * The one thing a reader cannot check for themselves. "Nothing
     * attached" is the sentence that gets somebody to go and look.
     */
    expect(purchaseBrief(brief)).toContain('Attached: the invoice with their ID, 3 photographs')
    expect(purchaseBrief({ ...brief, attachments: [] }))
      .toContain('Nothing attached')
  })

  it('leaves out what it has not got rather than printing it empty', () => {
    // A note of dashes is a note nobody reads to the bottom of.
    const bare = purchaseBrief({
      ...brief,
      phone: null, email: null, address: null, idNumber: null, recordedBy: null,
    })
    expect(bare).not.toContain('Phone:')
    expect(bare).not.toContain('Email:')
    expect(bare).not.toContain('Address:')
    expect(bare).not.toContain('Emirates ID:')
    expect(bare).not.toContain('null')
    expect(bare).not.toContain('undefined')
  })

  it('says whose invoice it is', () => {
    // Which decides whether anybody has to chase a document.
    expect(purchaseBrief(brief)).toContain('Invoice: self-billed by us')
    expect(purchaseBrief({ ...brief, selfBilled: false, supplierInvoiceNo: 'TR-9921' }))
      .toContain('Invoice: theirs, TR-9921')
  })

  it('marks a company, and carries its paperwork', () => {
    const company = purchaseBrief({
      ...brief,
      sellerKind: 'COMPANY',
      sellerName: 'Boneta Trading',
      tradeLicence: 'TL-123456',
      taxNumber: 'TRN-100200300',
    })
    expect(company).toContain('Bought from: Boneta Trading (company)')
    expect(company).toContain('Trade licence: TL-123456')
    expect(company).toContain('TRN: TRN-100200300')
  })

  it('prices each watch where there are several, and not where there is one', () => {
    /*
     * On one watch the line price is the total, and saying it twice
     * reads like a mistake somebody then checks.
     */
    const one = purchaseBrief(brief)
    expect(one.match(/306,500 AED/g)).toHaveLength(1)

    const several = purchaseBrief({
      ...brief,
      lines: [
        { stockNo: 1, description: 'Rolex A', serial: null, amount: '100,000 AED' },
        { stockNo: 2, description: 'Rolex B', serial: null, amount: '200,000 AED' },
      ],
      total: '300,000 AED',
    })
    expect(several).toContain('100,000 AED')
    expect(several).toContain('200,000 AED')
    expect(several).toContain('Paid: 300,000 AED')
  })
})

describe('getting it into WhatsApp', () => {
  it('opens the picker, because a group has no address', () => {
    // No link addresses a WhatsApp group — not even the Business API
    // does — so the person always chooses where it goes.
    expect(whatsappLink('hello')).toBe('https://wa.me/?text=hello')
  })

  it('escapes the note, which is twenty lines', () => {
    // A raw newline truncates a URL, and this message is mostly newlines.
    expect(whatsappLink('one\ntwo')).toContain('one%0Atwo')
  })

  it('still reads a number where one is given', () => {
    expect(whatsappNumber('0501234567')).toBe('971501234567')
    expect(whatsappNumber('123')).toBeNull()
  })

  it('names the file after the invoice', () => {
    expect(invoiceFilename('81')).toBe('purchase-invoice-81.pdf')
    expect(invoiceFilename(null)).toBe('purchase-invoice-copy.pdf')
  })
})

describe('what travels with the note', () => {
  const component = read('src/components/inventory/PurchaseShare.tsx')

  it('gathers the invoice and the photographs', () => {
    // "ID attachment and document attachment": the invoice already
    // carries the seller's document as its second page.
    expect(component).toContain("await fetch(`/api/purchases/${purchaseId}/invoice`)")
    expect(component).toContain("await fetch(`/api/images/${id}`)")
  })

  it('does not let one missing file stop the rest', () => {
    // A note with the invoice and no photographs is still the update.
    expect(component).toContain("if (!response?.ok) continue")
  })

  it('caps the photographs', () => {
    // A share sheet handed thirty pictures is a share sheet somebody
    // closes.
    expect(component).toContain('imageIds.slice(0, 6)')
  })

  it('hands everything to the share sheet where there is one', () => {
    expect(component).toContain('sharer.canShare?.({ files })')
    expect(component).toContain('await sharer.share({ files, text: message })')
  })

  it('downloads and opens the chat where there is not', () => {
    expect(component).toContain('link.download = file.name')
    expect(component).toContain("window.open(whatsappLink(message), '_blank', 'noopener')")
  })

  it('never treats a cancelled share as a failure', () => {
    expect(component).toContain("if ((error as Error)?.name === 'AbortError') return")
  })
})
