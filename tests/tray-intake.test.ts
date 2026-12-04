import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { coerceTray, MAX_TRAY_IMAGES, TRAY_TOOL } from '@/server/services/tray-ai'
import { costInBase } from '@/lib/tray-cost'
import { yearFromCard } from '@/lib/card-date'

const read = (path: string) => readFileSync(path, 'utf8')
const service = read('src/server/services/tray-ai.ts')
const action = read('src/app/actions/tray.ts')
const screen = read('src/components/inventory/TrayIntake.tsx')
const route = read('src/app/api/intake/tray/route.ts')

const schema = TRAY_TOOL.input_schema as unknown as {
  properties: {
    watches: { items: { properties: Record<string, { description?: string }>; required: string[] } }
    note: unknown
  }
  required: string[]
}

/**
 * A tray of watches, booked in from one photograph.
 *
 * Alex, with a picture of four Rolexes on bubble wrap, each beside its own
 * guarantee card: "I would like to be able to drop an image like this
 * somewhere and the system import them accordingly."
 *
 * That is how a delivery arrives — bagged, laid out, photographed before
 * anything is unpacked — and every reference and serial is already in the
 * one picture.
 */

const watch = (over: Record<string, unknown> = {}) => ({
  position: 'top left', model: '126500LN', serial: 'Q2226SG6', brand: 'Rolex',
  modelName: 'Daytona', cardDate: '05.09.2025', dial: 'White',
  caseMaterial: 'Steel', bracelet: 'Oyster', unreadable: '', ...over,
})

describe('what the photograph is asked for', () => {
  it('is one entry per watch, not one watch', () => {
    // The single-watch reader is told "these pictures are of one watch" and
    // uses several angles of it. This one is told there are several, and a
    // tool returning one could not express the pairing at all.
    expect(schema.properties.watches).toBeDefined()
    expect(TRAY_TOOL.name).toBe('record_watches')
    expect(TRAY_TOOL).toHaveProperty('strict', true)
  })

  it('asks where in the frame each watch was', () => {
    /*
     * The one error this can make that costs more than it saves is pairing
     * a card with the wrong watch — two records that each look right and
     * are both wrong, found out when one is sold. Position is what makes
     * that checkable against the picture at a glance.
     */
    expect(schema.properties.watches.items.required).toContain('position')
    expect(String(schema.properties.watches.items.properties.position.description))
      .toMatch(/how somebody checks the pairing/)
  })

  it('tells it to read the card lying with the watch, not the nearest one', () => {
    // The rule is unchanged; it is now scoped to the case where both are in
    // the frame, because a tray of cards alone has no pairing to get wrong.
    expect(service).toMatch(/pair each watch with the card lying WITH it, not the nearest card/)
    expect(service).toContain('Where watches and cards are both in the frame')
  })

  it('takes the date exactly as written and does not try to parse it', () => {
    // "06.04.2026" is the sixth of April or the fourth of June depending on
    // who filled the card in, and the model is in no position to know.
    expect(String(schema.properties.watches.items.properties.cardDate.description))
      .toMatch(/do not work out which part is the month/i)
  })

  it('leaves every field sayable as empty', () => {
    const items = schema.properties.watches.items
    expect([...items.required].sort()).toEqual(Object.keys(items.properties).sort())
  })

  it('thinks harder than the single-watch reader', () => {
    // Pairing is a spatial judgement across a whole frame.
    expect(service).toMatch(/const EFFORT = 'high'/)
  })
})

describe('turning the answer into rows', () => {
  it('keeps one row per watch, in the order read', () => {
    const reading = coerceTray({
      watches: [watch(), watch({ position: 'top right', model: '336933', serial: 'W76H2078' })],
      note: '',
    })!
    expect(reading.watches).toHaveLength(2)
    expect(reading.watches.map((w) => w.serial)).toEqual(['Q2226SG6', 'W76H2078'])
  })

  it('drops an entry that names no watch at all', () => {
    /*
     * A reflection counted as a watch, or a card nobody could read. Carrying
     * it into the review screen as an empty row is worse than not mentioning
     * it — somebody has to work out what it was before they can delete it.
     */
    const reading = coerceTray({
      watches: [watch(), watch({ model: '', serial: '', modelName: '', position: 'middle' })],
      note: '',
    })!
    expect(reading.watches).toHaveLength(1)
  })

  it('keeps a row that names a watch without a reference', () => {
    /*
     * The rule used to be reference-or-serial, which is right for a tray:
     * anything else there is a reflection. On a list it threw the reading
     * away — plenty of stock sheets have a description column and no
     * reference column, so every row failed the test and the screen said no
     * watches could be made out. "Rolex Submariner Date" is four keystrokes
     * from a bookable row, and far better than being told the picture was
     * unreadable.
     */
    const reading = coerceTray({
      watches: [{ model: '', serial: '', brand: 'Rolex', modelName: 'Submariner Date' }],
      source: 'list',
      note: '',
    })!
    expect(reading.watches).toHaveLength(1)
    expect(reading.watches[0].modelName).toBe('Submariner Date')
  })

  it('keeps a watch whose card gave only one of the two', () => {
    // Half a card is still a watch somebody can finish by hand.
    expect(coerceTray({ watches: [watch({ serial: '' })], note: '' })!.watches).toHaveLength(1)
    expect(coerceTray({ watches: [watch({ model: '' })], note: '' })!.watches).toHaveLength(1)
  })

  it('carries what could not be read, per watch', () => {
    const reading = coerceTray({
      watches: [watch({ unreadable: 'serial behind a reflection' })], note: 'the tray is cut off at the bottom',
    })!
    expect(reading.watches[0].unreadable).toBe('serial behind a reflection')
    expect(reading.note).toBe('the tray is cut off at the bottom')
  })

  it('caps a runaway reading, but not at one tray\u2019s worth', () => {
    /*
     * Twenty-four was right for a tray — no real delivery is photographed
     * thirty at a time. A screenshot of a stock sheet is a different animal:
     * forty rows on one screen is an ordinary Tuesday, and cutting there
     * would silently drop the bottom of somebody's spreadsheet, which is
     * worse than reading nothing at all.
     */
    const forty = Array.from({ length: 40 }, (_, i) => watch({ serial: `S${i}` }))
    expect(coerceTray({ watches: forty, note: '' })!.watches).toHaveLength(40)
    const hundred = Array.from({ length: 100 }, (_, i) => watch({ serial: `S${i}` }))
    expect(coerceTray({ watches: hundred, note: '' })!.watches).toHaveLength(50)
  })

  it('returns nothing for something that is not an answer', () => {
    expect(coerceTray(null)).toBeNull()
    expect(coerceTray('[]')).toBeNull()
  })
})

describe('the card’s date is the watch’s year, and nothing else', () => {
  it('takes the year from either way of writing it', () => {
    expect(yearFromCard('05.09.2025')).toBe('2025')
    expect(yearFromCard('04/03/2021')).toBe('2021')
    expect(yearFromCard('06.04.2026')).toBe('2026')
  })

  it('says nothing where the card did not', () => {
    expect(yearFromCard(null)).toBe('')
    expect(yearFromCard('')).toBe('')
    expect(yearFromCard('illegible')).toBe('')
  })

  it('never becomes the purchase date', () => {
    /*
     * What is printed after DATE OF PURCHASE is when the FIRST owner bought
     * it from a retailer. On a second-hand watch that is a different fact
     * from when this shop bought it, and writing it into the purchase date
     * would misdate the stock, the ageing report, and every margin worked
     * out from how long a piece was held.
     */
    expect(action).toMatch(/purchaseDate: booking\.purchaseDate/)
    expect(action).not.toMatch(/cardDate/)
    expect(screen).toMatch(/Not the date on the card/)
  })
})

describe('booking the tray in', () => {
  it('goes through the same commit the spreadsheet uses', () => {
    // Brands and suppliers created the same way, stock numbers allocated the
    // same way, movements written the same way, library photographs applied
    // the same way. A second implementation of any of that is a second thing
    // to keep right.
    expect(action).toMatch(/commitImport\(rows, actor\)/)
    expect(action).toMatch(/action: 'CREATE'/)
  })

  it('refuses a tray that has been booked in once already', () => {
    /*
     * A delivery photographed twice is the realistic mistake, and it leaves
     * two of everything with no obvious sign. The serial is the only thing
     * in a tray that identifies one watch, so it is what is checked.
     */
    expect(action).toMatch(/inArray\(watches\.serial, serials\)/)
    expect(action).toMatch(/booked in once already/)
  })

  it('checks again on the server what the screen already refused', () => {
    // The action is reachable without the screen, and the cost of trusting
    // it is stock records nobody can account for.
    for (const guard of [/Choose who these came from/, /Choose where they are/, /nothing to book in/]) {
      expect(action).toMatch(guard)
    }
  })

  it('is for somebody who may import, because that is what it does', () => {
    expect(action).toMatch(/requireCapability\('data:import'\)/)
  })

  it('writes nothing while it is only reading', () => {
    expect(route).not.toMatch(/db\.insert|commitImport|createWatch/)
  })
})

describe('the screen in front of it', () => {
  it('shows nothing until somebody has looked at it', () => {
    expect(screen).toMatch(/Check each one against its picture/)
    expect(screen).toMatch(/Book in \{rows\.length\}/)
  })

  it('will not book a row with no reference', () => {
    expect(screen).toMatch(/const missingReference = rows\?\.some\(\(row\) => row\.model\.trim\(\) === ''\)/)
    expect(screen).toMatch(/disabled=\{!ready \|\| missingReference\}/)
  })

  it('lets a row be thrown away', () => {
    // A card with no watch, or a watch already on the book.
    expect(screen).toMatch(/const drop = \(key: string\)/)
  })

  it('reads at a higher resolution than the gallery files at', () => {
    expect(screen).toMatch(/const READ_EDGE = 2400/)
  })

  it('looks at a bounded number of photographs', () => {
    expect(MAX_TRAY_IMAGES).toBeGreaterThanOrEqual(1)
    expect(route).toMatch(/files\.slice\(0, MAX_TRAY_IMAGES\)/)
  })
})

describe('what a watch cost, and in what', () => {
  const rates = { AED: 10_000, USD: 2_723, GBP: 2_047, HKD: 21_088 }
  const line = (cost: string, currency: string) => ({
    model: '126500LN', serial: '', brand: 'Rolex', modelName: '', year: '',
    dial: '', caseMaterial: '', bracelet: '', cost, currency,
  })

  it('converts into the base before it is stored', () => {
    /*
     * Alex: "the cost which currency is it seeking and this could be
     * different for different watches".
     *
     * It was seeking nothing, and taking whatever was typed as the base. A
     * watch bought for 19,750 dollars went into the book as 19,750 dirhams
     * — about a quarter of what it cost — on a record nothing downstream
     * had any reason to question.
     */
    // Major units, which is what an import row carries and the commit turns
    // back into minor — so the pennies are real rather than a rounding slip.
    expect(costInBase(line('19750', 'USD'), rates)).toBeCloseTo(72_530.3, 2)
    expect(costInBase(line('28500', 'AED'), rates)).toBe(28_500)
  })

  it('lets a delivery mix currencies, because they do', () => {
    const total = [line('28500', 'AED'), line('19750', 'USD')]
      .reduce((sum, one) => sum + (costInBase(one, rates) ?? 0), 0)
    expect(total).toBeCloseTo(101_030.3, 2)
  })

  it('leaves a cost nobody has yet as nothing', () => {
    // Blank is a real answer: a watch whose cost is not to hand.
    expect(costInBase(line('', 'AED'), rates)).toBeNull()
    expect(costInBase(line('  ', 'USD'), rates)).toBeNull()
  })

  it('falls back to the base for a currency that is not one of ours', () => {
    // Rather than throwing on a value a caller could put there by hand.
    expect(costInBase(line('100', 'XXX'), rates)).toBe(100)
  })
})

describe('a photograph the library already holds', () => {
  it('is looked up on the same pair the commit dresses from', () => {
    /*
     * Alex: "It should also try and find a stock image from the library for
     * the reference number should they exist." The commit has always done
     * it; this is the same lookup run early, so what the screen promises and
     * what the commit does cannot come apart.
     */
    expect(route).toMatch(/eq\(referenceImages\.brandId, brandId\), eq\(referenceImages\.reference, key\)/)
    expect(route).toMatch(/referenceKey\(reference\)/)
  })

  it('is shown on the row, which also checks the reference', () => {
    // A library photograph of a Daytona against a row reading GMT-Master is
    // a reference read wrong, and that is visible at a glance.
    expect(screen).toMatch(/\/api\/reference-images\/\$\{row\.libraryImageId\}/)
    expect(screen).toMatch(/will arrive wearing it/)
  })
})

describe('the watch itself, cut out of the photograph', () => {
  it('is asked for as percentages, so it survives the downscale', () => {
    const box = (TRAY_TOOL.input_schema as unknown as {
      properties: { watches: { items: { properties: { box: { properties: Record<string, unknown> } } } } }
    }).properties.watches.items.properties.box
    expect(Object.keys(box.properties).sort()).toEqual(['h', 'w', 'x', 'y'])
  })

  it('falls back to words where it could not be placed', () => {
    // A missing thumbnail is a worse row, not a broken screen.
    expect(screen).toMatch(/\{row\.position \?\? 'not placed'\}/)
  })
})

describe('a photograph of the paperwork alone', () => {
  const tray = read('src/server/services/tray-ai.ts')
  const single = read('src/server/services/watch-ai.ts')
  const ui = read('src/components/inventory/TrayIntake.tsx')
  const action = read('src/app/actions/reference.ts')

  it('is a reading, not a failure', () => {
    /*
     * Alex: "doesn\u2019t read just paperwork it should if needed, better
     * with watch but should still be able to read just cards if we dont have
     * the watches to hand it can get enough details from the cards alone."
     *
     * The prompt used to say a card with no watch "goes in note rather than
     * becoming an entry", so a tray of cards came back empty with a polite
     * remark. The card carries the reference, the serial and the date, which
     * is most of a stock record.
     */
    expect(tray).toContain('CARDS ALONE, where the watches are not to hand')
    expect(tray).toContain('per card with no watch')
    expect(tray).not.toContain('A card with no watch, or a watch whose card is not in frame, goes in "note"')
  })

  it('does not treat the missing watch as something unreadable', () => {
    // It is a normal way for stock to arrive, and flagging it would put a
    // warning on every row of a perfectly good delivery of paperwork.
    expect(tray).toContain('that is a complete and correct entry rather than a failed one')
    expect(single).toContain('a card with no watch is a normal way for stock to arrive')
  })

  it('still refuses a watch whose card is absent', () => {
    // That one genuinely cannot give a serial, so there is nothing to
    // identify the record by afterwards.
    expect(tray).toContain('A watch whose card is not in frame cannot give a serial')
  })

  it('crops to the card when there is no watch to crop to', () => {
    expect(tray).toContain('around the card alone, or the single row of the list')
  })

  it('keeps a card-only row through the coercion', () => {
    // The filter keeps anything with a reference or a serial, which is
    // exactly what a card gives.
    const reading = coerceTray({
      watches: [{ model: '126610LN', serial: 'K8H42N19', position: 'top left' }],
      note: null,
    })
    expect(reading?.watches).toHaveLength(1)
    expect(reading?.watches[0].serial).toBe('K8H42N19')
    expect(reading?.watches[0].dial).toBeNull()
  })
})

describe('booking in a delivery from somebody new', () => {
  const ui = read('src/components/inventory/TrayIntake.tsx')
  const action = read('src/app/actions/reference.ts')

  it('can add the supplier without abandoning the tray', () => {
    /*
     * Alex: "Doesn\u2019t let you add new?"
     *
     * It was a plain select. A delivery from a supplier not yet on the
     * register meant leaving the screen, adding one, and starting the upload
     * again — on the one screen where a new supplier is the ordinary case.
     */
    expect(ui).toContain('<ComboSelect')
    expect(ui).toContain('createSupplierInlineAction(label)')
    expect(ui).toContain('createLabel="Add supplier"')
  })

  it('keys the supplier by name, as the import does', () => {
    // Swapping to an id here would mean two different answers to what this
    // field is, on the two sides of the same form.
    expect(ui).toContain('options={suppliers.map((s) => ({ value: s.name, label: s.name }))}')
    expect(ui).toContain('return { value: name, label: name }')
  })

  it('does not let a half-typed search become a supplier', () => {
    /*
     * The register had "e" and "ed" in it beside "Edward Jackson". A picker
     * that creates whatever was typed turns an abandoned search into a
     * permanent row on a register used by every stock record.
     */
    expect(action).toContain('if (trimmed.length < 4)')
    expect(action).toContain('.startsWith(trimmed.toLowerCase())')
    expect(action).toContain('Did you mean ${prefix.name}?')
  })

  it('still allows a short name somebody means', () => {
    // Blocking every prefix would dead-end a genuine two-letter trading
    // name, so the message points at the page where it can still be added.
    expect(action).toContain('add it on the Suppliers page')
  })
})

/**
 * A picture of the seller's list.
 *
 * Alex: "Cant add image of spreadsheet sometimes it should still work even
 * if no photos of watches and scan the detail and create a list the same."
 *
 * He is right that it is the same job. A delivery turns up as a tray on a
 * desk, as a pile of cards with the watches still in a safe, or as a stock
 * sheet in a screenshot, and in all three the question is "what are these,
 * one row each". Reading only the first was the reader deciding how a
 * delivery is allowed to arrive.
 */
describe('a picture of the list rather than the watches', () => {
  it('is named as one of the three things this reads', () => {
    expect(service).toContain('A LIST — a spreadsheet, a stock sheet')
    expect(service).toContain('READING A LIST')
    // And the prompt no longer opens by asserting the watches are laid out,
    // which is what made a screenshot of a sheet a failed reading.
    expect(service).not.toContain('Usually the watches are laid out')
  })

  it('takes a row as complete even when most of its cells are empty', () => {
    // A list that gives nothing but "Rolex 126610LV" is one good row, not a
    // failed reading.
    expect(service).toContain('A row is a complete and correct entry even when most of its columns are empty')
  })

  it('leaves the rows it should not book', () => {
    // Totals and headings are not watches; a struck-through row might still
    // be one, so it is read and flagged rather than dropped on our side.
    expect(service).toContain('heading rows, subtotals, totals')
    expect(service).toContain('struck through, marked sold, or marked reserved')
  })

  it('reads the price and the currency, which is most of the point', () => {
    const props = schema.properties.watches.items.properties
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['price', 'currency', 'year']))
    expect(schema.properties.watches.items.required).toEqual(
      expect.arrayContaining(['price', 'currency', 'year']),
    )
    // Without the price every row still has to be typed by hand, and the
    // picture saved nothing worth having.
    expect(props.price?.description).toMatch(/digits and separators only/)
  })

  it('takes a currency only if the shop can actually convert it', () => {
    /*
     * A code nothing downstream handles would put a number on a row and
     * price it wrong in silence — the exact fault this screen was rebuilt
     * to stop, one step further back.
     */
    const reading = coerceTray({
      watches: [
        { model: '126610LV', price: '9500', currency: 'usd' },
        { model: '126610LN', price: '9500', currency: 'CHF' },
      ],
      source: 'list',
      note: '',
    })!
    expect(reading.watches[0].currency).toBe('USD')
    expect(reading.watches[1].currency).toBeNull()
  })

  it('takes a year only where it is a year', () => {
    const reading = coerceTray({
      watches: [
        { model: 'A', year: '2019' },
        { model: 'B', year: 'circa 2015' },
        { model: 'C', year: 'unknown' },
      ],
      source: 'list',
      note: '',
    })!
    expect(reading.watches.map((w) => w.year)).toEqual(['2019', '2015', null])
  })

  it('says which of the three it was looking at', () => {
    // The review screen tells somebody to check each row against its
    // picture, which is advice for a tray and nonsense for a spreadsheet.
    expect(coerceTray({ watches: [], source: 'list', note: '' })?.source).toBe('list')
    expect(coerceTray({ watches: [], source: 'tray', note: '' })?.source).toBe('tray')
    expect(coerceTray({ watches: [], source: 'nonsense', note: '' })?.source).toBe('unclear')
    expect(coerceTray({ watches: [], note: '' })?.source).toBe('unclear')
    expect(route).toContain('source: reading.source')
  })

  it('seeds the cost and its currency onto the row', () => {
    expect(screen).toContain("cost: watch.price ?? ''")
    expect(screen).toContain('currency: watch.currency ?? currency')
    // And the year column of a sheet beats the date printed on a card.
    expect(screen).toContain('year: watch.year ?? yearFromCard(watch.cardDate)')
  })

  it('moves the batch currency to whatever the sheet was priced in', () => {
    /*
     * Otherwise the select at the top says AED over a column of rows the
     * reader correctly marked USD — and the first nudge of that control,
     * which moves every row with it, turns a sheet of dollars into a sheet
     * of dirhams worth a quarter as much.
     */
    expect(screen).toContain('const found = majorityCurrency(read)')
    expect(screen).toContain('if (found) setCurrency(found)')
  })

  it('says what it could not find rather than blaming the photograph', () => {
    /*
     * "No watches could be made out in that photograph" was the whole answer
     * to a screenshot of a stock sheet, which reads as the picture being bad
     * when the reader had simply never been told a list was a thing it might
     * be shown.
     */
    // As a string the screen can show, not as the sentence in the comment
    // explaining why it no longer does.
    expect(screen).not.toContain("'No watches could be made out")
    expect(screen).toContain('no watches, no cards, and no rows')
    // And the screen says up front that it takes one, so somebody holding a
    // dealer's sheet knows it is wanted.
    expect(screen).toContain('a spreadsheet, stock sheet or invoice')
  })

  it('tells somebody where a price came from before they book it', () => {
    // A sheet's price column is whatever the seller called it, and this
    // screen books it as what the shop paid. Usually the same number, and
    // occasionally not.
    expect(screen).toContain('check them against what was actually agreed')
  })
})

/*
 * Alex, of the tray screen: "It does not let you update image."
 *
 * It did not, in two ways at once. The crop was a picture on a screen with
 * nothing to press, and it was dropped on the way to the commit — so a tray
 * of eight watches went into stock as eight grey boxes unless the library
 * happened to hold the reference.
 */
describe('the photograph a tray row carries', () => {
  const service = read('src/server/services/import-service.ts')

  it('is pressable, and says which it will do', () => {
    expect(screen).toContain('onClick={() => rephotograph(row.key)}')
    expect(screen).toContain("{row.photo ? 'change' : 'add'}")
  })

  it('replaces the row it was taken for, and no other', () => {
    expect(screen).toContain('row.key === key ? { ...row, photo: String(reader.result) } : row')
  })

  it('refuses a file that is not a photograph', () => {
    expect(screen).toContain('if (!isUploadableImage(file))')
  })

  it('survives the trip to the commit', () => {
    /*
     * The whole bug. `thumb` was stripped out of every line on its way to
     * the action, so the picture existed only on the screen.
     */
    expect(screen).not.toMatch(/thumb: _t/)
    expect(action).toContain('photo: line.photo')
  })

  it('beats the library copy of the same reference', () => {
    /*
     * A photograph of the watch in front of somebody is better evidence
     * than a stock shot of the reference, and two photographs would mean
     * the one they took is not the one shown.
     */
    expect(service).toContain('const own = await attachOwnPhotographs(booked, actor.id)')
    expect(service).toContain('dressFromLibrary(booked.filter((watch) => !watch.photo), actor.id)')
  })

  it('does not lose the booking over a picture it cannot decode', () => {
    // The watches are the point of the screen; the picture is a bonus.
    expect(service).toContain('if (!match) continue')
    expect(service).toContain("logger.warn('tray photograph could not be saved'")
  })

  it('only takes a data URL that is actually an image', () => {
    expect(service).toMatch(/\/\^data:\(image\\\/\[a-z\+\]\+\);base64,\(\.\+\)\$\/i/)
  })
})

/*
 * A tray arrives carrying its photographs, which is a bigger request than a
 * server action takes by default — and the failure is a raw "Body exceeded
 * 1mb limit" with the whole booking lost.
 */
describe('a tray that fits in a request', () => {
  const config = read('next.config.mjs')

  it('raises the limit a delivery has to fit inside', () => {
    expect(config).toContain("serverActions: { bodySizeLimit: '12mb' }")
  })

  it('does not send the reader-sized photograph into the book', () => {
    // 2400px is what a serial is read off; a gallery picture is smaller, and
    // every row's travels in one request.
    expect(screen).toContain('downscaleImage(file, { maxEdge: 1200, quality: 0.8 })')
    expect(screen).toContain('const READ_EDGE = 2400')
  })
})
