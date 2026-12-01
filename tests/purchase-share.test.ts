import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  invoiceFilename, purchaseMessage, whatsappLink, whatsappNumber,
} from '@/lib/purchase-message'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('the message a seller gets', () => {
  const base = {
    invoiceNo: '81',
    sellerName: 'Jordan Fairweather',
    lines: ['Rolex 126710BLRO SN: TEST0001'],
    total: '210,000 AED',
    businessName: 'One Street Watches',
  }

  it('leads with their name, the invoice and the figure', () => {
    const text = purchaseMessage(base)
    expect(text).toContain('Hello Jordan Fairweather,')
    expect(text).toContain('invoice 81')
    expect(text).toContain('Rolex 126710BLRO SN: TEST0001')
    expect(text).toContain('Total: 210,000 AED')
  })

  it('still reads properly with no invoice number and no name', () => {
    // A purchase a company invoiced has no number of ours, and a walk-in
    // may have given only a surname.
    const text = purchaseMessage({ ...base, invoiceNo: null, sellerName: '' })
    expect(text).toContain('Hello,')
    expect(text).toContain('Here is your copy of the purchase from One Street Watches.')
    expect(text).not.toContain('undefined')
    expect(text).not.toContain('null')
  })

  it('names every watch on a purchase of several', () => {
    const text = purchaseMessage({ ...base, lines: ['Rolex A', 'Rolex B', 'Rolex C'] })
    for (const line of ['Rolex A', 'Rolex B', 'Rolex C']) expect(text).toContain(line)
  })
})

describe('opening the chat on the right person', () => {
  it('reads a number however it was written', () => {
    expect(whatsappNumber('+971 50 123 4567')).toBe('971501234567')
    expect(whatsappNumber('00971501234567')).toBe('00971501234567')
  })

  it('gives a local UAE mobile its country code', () => {
    /*
     * 050… is how it is written on a card in Dubai and is not dialable
     * from WhatsApp, which wants the country. Only this one is assumed:
     * any other local format cannot be guessed without getting it wrong.
     */
    expect(whatsappNumber('0501234567')).toBe('971501234567')
  })

  it('treats something too short to be a number as no number', () => {
    // Opening a chat on "123" is worse than offering the picker.
    expect(whatsappNumber('123')).toBeNull()
    expect(whatsappNumber('')).toBeNull()
    expect(whatsappNumber(null)).toBeNull()
  })

  it('falls back to the picker rather than a broken link', () => {
    expect(whatsappLink(null, 'hello')).toBe('https://wa.me/?text=hello')
    expect(whatsappLink('+971501234567', 'hello')).toBe('https://wa.me/971501234567?text=hello')
  })

  it('escapes the message, which has newlines in it', () => {
    // A raw newline in a URL truncates it, and the message is six lines.
    expect(whatsappLink(null, 'one\ntwo')).toContain('one%0Atwo')
  })

  it('names the file after the invoice', () => {
    expect(invoiceFilename('81')).toBe('purchase-invoice-81.pdf')
    expect(invoiceFilename(null)).toBe('purchase-invoice-copy.pdf')
  })
})

describe('how the document actually travels', () => {
  const component = read('src/components/inventory/PurchaseShare.tsx')

  it('hands the file to the share sheet where there is one', () => {
    // One tap on a phone: pick the chat and it is sent, with the message
    // riding along as the text.
    expect(component).toContain('sharer.canShare?.({ files: [file] })')
    expect(component).toContain('await sharer.share({ files: [file], text: message })')
  })

  it('downloads and opens the chat where there is not', () => {
    /*
     * No site can attach a file to a WhatsApp chat on a laptop. The
     * invoice downloads and the chat opens with the message typed, which
     * is one drag short of automatic and is the floor.
     */
    expect(component).toContain('link.download = file.name')
    expect(component).toContain("window.open(whatsappLink(phone, message), '_blank', 'noopener')")
    expect(component).toContain("'The invoice has downloaded'")
  })

  it('never treats a cancelled share as a failure', () => {
    // Somebody backing out of the share sheet has not hit an error.
    expect(component).toContain("if ((error as Error)?.name === 'AbortError') return")
  })

  it('fetches no document where we did not write one', () => {
    // A company that invoiced us has its own paperwork; there is nothing
    // of ours to send, and the message goes alone.
    expect(component).toContain('if (selfBilled) {')
  })
})
