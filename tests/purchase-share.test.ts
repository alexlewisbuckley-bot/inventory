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
    expect(text).toContain('Richard Mille RM72-01')
    expect(text).toContain('Serial: TEST0001')
    expect(text).toContain('Paid: 306,500 AED · Bank transfer')
    expect(text).toContain('VAT: Margin scheme')
    expect(text).toContain('Bought from: Jordan Fairweather')
    expect(text).toContain('Recorded by: Alex Buckley')
  })

  it('leaves the stock number off', () => {
    /*
     * Alex asked for it off. It is our number, not the watch's, and the
     * people reading this in a group identify a piece by its reference
     * and serial — which is also what they can check against the thing
     * in front of them.
     */
    expect(purchaseBrief(brief)).not.toMatch(/Stock \d/)
  })

  it('carries the document the purchase was taken against', () => {
    // A dealer has to be able to account for a second-hand purchase, and
    // this is the message that says they can.
    const text = purchaseBrief(brief)
    expect(text).toContain('Emirates ID: 784-1990-1234567-1 (expires 2036-06-18)')
    expect(text).toContain('22 Example Villas, Dubai, United Arab Emirates')
  })

  it('says what is on file, and says when nothing is', () => {
    /*
     * The one thing a reader cannot check for themselves. "Nothing on
     * file" is the sentence that gets somebody to go and look.
     */
    expect(purchaseBrief(brief)).toContain('On file: the invoice with their ID, 3 photographs')
    expect(purchaseBrief({ ...brief, attachments: [] }))
      .toContain('Nothing on file')
  })

  it('does not claim the paperwork is on the message itself', () => {
    /*
     * Both buttons send this same string, and Copy cannot carry a file.
     * Alex copied the note, read "Attached", and asked where the ID and
     * the invoice were — so the word is gone, in either state.
     */
    expect(purchaseBrief(brief)).not.toMatch(/Attached/i)
    expect(purchaseBrief({ ...brief, attachments: [] })).not.toMatch(/Attached/i)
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
        { description: 'Rolex A', serial: null, amount: '100,000 AED' },
        { description: 'Rolex B', serial: null, amount: '200,000 AED' },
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
    expect(component).toContain('chat.location.href = whatsappLink(message)')
  })

  it('claims the window before it fetches anything', () => {
    /*
     * The bug Alex hit. A browser only lets a page open a window while
     * it still counts as a response to the click, and gathering the
     * invoice and the photographs takes several round trips — so by the
     * time the old code called `window.open`, the gesture had expired
     * and the popup blocker ate it without a word. The files downloaded
     * and no chat ever appeared.
     */
    const send = component.slice(component.indexOf('const send = async'))
    expect(send.indexOf("window.open('', '_blank')")).toBeLessThan(send.indexOf('await gather()'))
  })

  it('can still point the window it claimed', () => {
    /*
     * `noopener` makes `window.open` return null by specification, so a
     * window opened with it can never be navigated — which is how the
     * first version of this fix opened a blank tab and then told the
     * person their browser had blocked it. The protection is kept by
     * clearing the handle instead.
     */
    expect(component).not.toContain("window.open('', '_blank', 'noopener')")
    expect(component).toContain('chat.opener = null')
  })

  it('says so when the blocker refuses even that', () => {
    // Silently doing nothing is what made this impossible to diagnose.
    expect(component).toContain("'Your browser blocked the WhatsApp window'")
    expect(component).toContain('Allow pop-ups for this site')
  })

  it('does not leave a blank tab behind when the share sheet is used', () => {
    /*
     * Scoped to the share-sheet branch, not the file. The same call
     * appears in the catch, so a check for the text anywhere passes
     * whether or not the branch that needs it has one — which is the
     * shape of guard that let a broken Sales screen through this
     * morning.
     */
    const branch = component.slice(
      component.indexOf('if (files.length > 0 && sharer.share'),
      component.indexOf('await sharer.share'),
    )
    expect(branch).toContain('chat?.close()')
  })

  it('carries the note and the lead photograph on the first press', () => {
    /*
     * Alex: "Copy into group still doesn't paste into WhatsApp with
     * images attached." It writes both now, in one clipboard item, which
     * is the pair a chat reads to attach a picture with a caption.
     */
    expect(component).toContain("const url = pictures > 0 ? `/api/images/${imageIds[step]}` : null")
    expect(component).toContain('copyWithPicture(leading ? message : null, url)')
  })

  it('says on the button which photograph is next', () => {
    /*
     * A clipboard holds one picture, so several are several presses —
     * and a button whose behaviour changes without saying so is a
     * button nobody trusts twice.
     */
    expect(component).toContain('`Copy photo ${step + 1} of ${pictures}`')
    expect(component).toContain('{copyLabel}')
  })

  it('comes back round to the note after the last photograph', () => {
    // Otherwise the button is spent and the note is unreachable.
    expect(component).toContain('const next = pictures > 0 ? (step + 1) % pictures : 0')
  })

  it('still says the invoice cannot go on a clipboard', () => {
    /*
     * The thing somebody assumes. Alex copied the note and asked why
     * the ID and the invoice had not come with it — and no browser will
     * put a PDF on a clipboard in a form WhatsApp will take, which a
     * real Chromium confirms by refusing the type outright. The only
     * way anybody learns that is if the toast says so.
     */
    expect(component).toContain('a clipboard will not take a PDF')
    expect(component).toContain("'The note is copied'")
  })

  it('never treats a cancelled share as a failure', () => {
    expect(component).toContain("if ((error as Error)?.name === 'AbortError') return")
  })
})
