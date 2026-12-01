'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check, CircleAlert, IdCard, Loader2, Plus, RotateCcw, Upload, Watch,
} from 'lucide-react'
import { cn } from '@/lib/cn'
import { downscaleImage, isUploadableImage } from '@/lib/downscale'
import { foundIn, kindsFor, type Found, type SellerReading } from '@/lib/purchase-reading'
import { IMAGE_KIND_LABELS, type ImageKind } from '@/lib/enums'
import type { PurchaseReadResponse } from '@/app/api/purchases/read/route'
import type { WatchReading } from '@/server/services/watch-ai'

/**
 * Read at a higher resolution than the photographs are filed at.
 *
 * The same reasoning as the stock intake: a serial is sixteen characters
 * perhaps two hundred pixels wide in the frame, and the difference
 * between an 8 and a B is a couple of pixels. An Emirates ID number is
 * worse — fifteen digits in a line, printed small, over a patterned
 * background. The reading copy is made larger and thrown away; what gets
 * filed is still the ordinary one.
 */
const READ_EDGE = 2000

export interface HeldFile { file: File; kind: ImageKind; url: string }

type Phase = 'idle' | 'reading' | 'done' | 'failed'

/**
 * Drop the ID, the watch and the card, and let them fill the form.
 *
 * Alex: "lead with drag and drop for ID & Watch & Card images that
 * identify everything that is needed."
 *
 * The three documents on the counter carry nearly every field below them:
 * the Emirates ID has the seller's name, number, nationality and expiry;
 * the card has the reference, the serial and the year; the watch has the
 * dial, the metal and the bracelet. Typing all of that off photographs on
 * the same screen is transcription, and the serial and the ID number are
 * the two fields nobody can check afterwards.
 *
 * It fills the form and stops. The price, how they were paid and the
 * invoice number are in no photograph, and every field it did fill is
 * sitting in an ordinary box above an ordinary Save — read, shown, and
 * changed by whoever is looking at the documents.
 */
export function PurchaseIntake({ onRead, onFiles }: {
  onRead: (watch: WatchReading & { brandId: string | null }, seller: SellerReading) => void
  onFiles: (files: HeldFile[]) => void
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [held, setHeld] = useState<HeldFile[]>([])
  const [found, setFound] = useState<Found[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [unreadable, setUnreadable] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  /*
   * Whether the next pick joins what is held or replaces it.
   *
   * One hidden file input serves both the empty dropzone and the "Add
   * another" button, and a ref rather than state because the change
   * event fires long after the click that set it.
   */
  const adding = useRef(false)
  /** What is held, readable without waiting for a render. */
  const heldRef = useRef<HeldFile[]>([])

  // Object URLs, and a tab that takes in twenty watches leaks twenty.
  const urls = useRef<string[]>([])
  useEffect(() => () => { urls.current.forEach((url) => URL.revokeObjectURL(url)) }, [])

  /*
   * Reading again, without throwing away the first reading.
   *
   * The documents do not arrive at once. Somebody photographs the ID
   * while the seller is holding it, then turns the watch over for the
   * serial, then finds the card in the box — and until now the second
   * photograph had to be dropped at the same moment as the first or not
   * at all, because the only thing on offer afterwards was "Start
   * again". Alex: "Should be able to add a second image after the first
   * one."
   *
   * `adding` keeps what is already held and merges what comes back. The
   * form itself already only fills empty fields from a reading, so a
   * photograph of the watch cannot wipe the seller read off the ID.
   */
  const read = useCallback(async (files: File[], adding = false) => {
    const images = files.filter(isUploadableImage)
    if (images.length === 0) {
      setNote('Those were not photographs. Drop the ID, the watch and its card.')
      setPhase('failed')
      return
    }

    setPhase('reading')
    setNote(null)
    setUnreadable(null)

    try {
      const body = new FormData()
      const sent: File[] = []
      for (const image of images) {
        const { file } = await downscaleImage(image, { maxEdge: READ_EDGE, quality: 0.9 })
        body.append('files', file)
        sent.push(image)
      }

      const response = await fetch('/api/purchases/read', { method: 'POST', body })
      const payload = (await response.json()) as PurchaseReadResponse & { error?: string }

      if (!response.ok || !payload.watch) {
        /*
         * Three different nothings, said three different ways.
         *
         * No key is not a failure and must not read like one — the form
         * below works perfectly well by hand, and telling somebody their
         * photographs were rejected when nobody looked at them is the
         * sentence that makes a feature feel broken.
         */
        setNote(
          !response.ok ? (payload.error ?? 'The reading was refused.')
            : payload.configured
              ? `They could not be read — ${payload.error ?? 'nothing came back'}. Fill the form in below.`
              : 'Reading photographs is not switched on for this deployment. Fill the form in below.',
        )
        // Keep them anyway. They are still the right photographs to file
        // against the watch, whether or not anything could be read off them.
        keep(sent, [])
        setPhase('failed')
        return
      }

      // Held in locals: the narrowing above is lost inside the state
      // updaters below, and `payload.watch` is nullable on the wire.
      const watch = payload.watch
      const seller = payload.seller ?? emptySeller

      keep(sent, watch.imageKinds)
      onRead(watch, seller)
      /*
       * One line per thing, with the newer reading winning a field the
       * older one also found. Two photographs of the same card should
       * not produce the ID number twice.
       */
      setFound((current) => {
        const fresh = foundIn(watch, seller)
        if (!adding) return fresh
        const names = new Set(fresh.map((entry) => entry.field))
        return [...current.filter((entry) => !names.has(entry.field)), ...fresh]
      })
      // Only the newest reading can say a watch was unreadable; an older
      // complaint about a photograph already superseded is noise.
      setUnreadable(watch.unreadable)
      setPhase('done')
    } catch {
      setNote('Something went wrong sending those photographs.')
      setPhase('failed')
    }

    function keep(files: File[], kinds: readonly string[]) {
      const sorted = kindsFor(files.length, kinds)
      const fresh = files.map((file, index) => {
        const url = URL.createObjectURL(file)
        urls.current.push(url)
        return { file, kind: sorted[index]!, url }
      })
      /*
       * The parent is told outside the updater.
       *
       * Calling `onFiles` inside it sets state on another component
       * while this one is rendering, which React warns about and which
       * runs twice in development. `heldRef` carries what is currently
       * held so appending does not need the updater's argument.
       */
      const next = adding ? [...heldRef.current, ...fresh] : fresh
      heldRef.current = next
      setHeld(next)
      onFiles(next)
    }
  }, [onFiles, onRead])

  /**
   * Correct what a photograph is.
   *
   * The parent is told straight away, because the only thing it does
   * with these is decide which one is the identity document when the
   * purchase is saved.
   */
  const retag = (index: number, kind: HeldFile['kind']) => {
    const next = heldRef.current.map((photo, at) => (at === index ? { ...photo, kind } : photo))
    heldRef.current = next
    setHeld(next)
    onFiles(next)
  }

  const reset = () => {
    heldRef.current = []
    setHeld([])
    onFiles([])
    setFound([])
    setPhase('idle')
    setNote(null)
    setUnreadable(null)
  }

  return (
    <section className="flex flex-col gap-3">
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          const more = adding.current
          adding.current = false
          if (files.length) void read(files, more)
        }}
      />

      {/*
        * The big dropzone belongs to an empty start only.
        *
        * Reading a second photograph used to throw the panel away and
        * put "Drop the ID, the watch and its card" back on screen — so
        * for ten seconds the page looked as though it had forgotten the
        * first one and was asking for everything again.
        */}
      {phase === 'idle' || (phase === 'reading' && held.length === 0) ? (
        <button
          type="button"
          onClick={() => { adding.current = false; input.current?.click() }}
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            const files = Array.from(event.dataTransfer.files)
            if (files.length) void read(files)
          }}
          disabled={phase === 'reading'}
          className={cn(
            'flex w-full flex-col items-center gap-3 rounded-lg border-2 border-dashed px-5 py-9 text-center transition-colors',
            dragging
              ? 'border-teal-500 bg-teal-500/10'
              : 'border-line-strong bg-surface-subtle hover:border-teal-500 hover:bg-surface-raised',
          )}
        >
          {phase === 'reading' ? (
            <>
              <Loader2 className="size-7 animate-spin text-content-secondary" aria-hidden />
              <span className="text-body font-bold text-content-primary">Reading them…</span>
              <span className="text-caption text-content-secondary">
                Ten seconds or so. The form fills itself when they come back.
              </span>
            </>
          ) : (
            <>
              <span className="flex items-center gap-3 text-content-secondary" aria-hidden>
                <IdCard className="size-7" />
                <Watch className="size-7" />
                <Upload className="size-7" />
              </span>
              <span className="text-body font-bold text-content-primary">
                Drop the ID, the watch and its card
              </span>
              <span className="max-w-sm text-caption text-content-secondary">
                They fill in the seller, their Emirates ID number, the reference and
                the serial. Everything stays editable, and the photographs are filed
                against the watch.
              </span>
            </>
          )}
        </button>
      ) : (
        /*
         * The panel takes photographs too.
         *
         * Somebody who has just dropped the ID and is holding the watch
         * should be able to drop it where they are already looking,
         * rather than hunting for a control. The button is there for the
         * same act by a different route.
         */
        <div
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            const files = Array.from(event.dataTransfer.files)
            if (files.length) void read(files, true)
          }}
          className={cn(
            'rounded-lg border bg-surface-raised p-4 transition-colors',
            dragging ? 'border-teal-500 bg-teal-500/10' : 'border-line-subtle',
          )}
        >
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {phase === 'done' || phase === 'reading'
              ? <Check className="size-4 text-content-accent" aria-hidden />
              : <CircleAlert className="size-4 text-content-warning" aria-hidden />}
            <p className="flex-1 text-small font-semibold text-content-primary">
              {phase === 'done' || phase === 'reading'
                ? `${found.length} ${found.length === 1 ? 'thing' : 'things'} read off ${held.length} ${held.length === 1 ? 'photograph' : 'photographs'}`
                : 'Nothing was read'}
            </p>
            {phase === 'reading' ? (
              <span className="inline-flex items-center gap-1.5 text-caption text-content-secondary">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                Reading it…
              </span>
            ) : (
              <button
                type="button"
                onClick={() => { adding.current = true; input.current?.click() }}
                className="inline-flex items-center gap-1.5 text-caption font-semibold text-content-accent hover:underline"
              >
                <Plus className="size-3.5" aria-hidden />
                Add another photograph
              </button>
            )}
            <button
              type="button"
              onClick={reset}
              className="inline-flex items-center gap-1.5 text-caption font-semibold text-content-secondary hover:text-content-primary"
            >
              <RotateCcw className="size-3.5" aria-hidden />
              Start again
            </button>
          </div>

          {note && <p className="mb-3 text-caption text-content-secondary">{note}</p>}

          {/*
            What it found, listed against what is on the counter.

            A dealer glances down this with the documents in their hand.
            A suspect ID number is called out here rather than only in the
            field below, because this is where somebody is still looking.
          */}
          {found.length > 0 && (
            <dl className="mb-3 grid gap-x-4 gap-y-1 sm:grid-cols-2">
              {found.map((item) => (
                <div key={item.field} className="flex items-baseline gap-2 text-caption">
                  <dt className="w-20 shrink-0 text-content-secondary">{item.field}</dt>
                  <dd className={cn(
                    'min-w-0 flex-1 font-semibold',
                    item.suspect ? 'text-content-warning' : 'text-content-primary',
                  )}>
                    {item.value}
                    {item.suspect && ' — check this against the card'}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {unreadable && (
            <p className="mb-3 text-caption text-content-secondary">
              Could not make out: {unreadable}
            </p>
          )}

          {/*
            What each photograph is, and a way to say so.
            
            The reading guesses this, and when it cannot read at all —
            no key, a dark photograph, a refusal — every picture falls
            back to "Watch". An identity document labelled Watch is
            filed as a picture of the watch and never reaches the
            seller's record, so the invoice goes out without it and
            nothing on screen said a word.
            
            So the label is a control. The person holding the documents
            knows which is which, and now there is somewhere to say it.
           */}
          {held.length > 0 && (
            <ul className="flex flex-wrap gap-3">
              {held.map((photo, index) => (
                <li key={photo.url}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.url}
                    alt=""
                    className="size-16 rounded-sm border border-line-subtle object-cover"
                  />
                  <label className="mt-1 block">
                    <span className="sr-only">What this photograph is</span>
                    <select
                      value={photo.kind}
                      onChange={(event) => retag(index, event.target.value as HeldFile['kind'])}
                      className="w-16 rounded-sm border border-line-subtle bg-surface-raised px-1 py-0.5 text-micro text-content-secondary"
                    >
                      {(['WATCH', 'CARD', 'DOCUMENT', 'TRADE'] as const).map((kind) => (
                        <option key={kind} value={kind}>{IMAGE_KIND_LABELS[kind]}</option>
                      ))}
                    </select>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

const emptySeller: SellerReading = {
  firstName: null, lastName: null, idNumber: null, nationality: null,
  expiresOn: null, documentKind: null, idNumberSuspect: false,
}

