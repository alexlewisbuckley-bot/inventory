'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { BookOpen, Check, HelpCircle, Sparkles, Type, Wand2 } from 'lucide-react'
import { Button, Chip, useToast } from '@/components/ui'
import { scanGapsAction } from '@/app/actions/gaps'
import { amendWatchAction } from '@/app/actions/watches'
import { emptyMessage, type Suggestion } from '@/lib/gap-suggestions'
import type { Tidy, TidyField } from '@/lib/vocabulary-tidy'
import { cn } from '@/lib/cn'

/**
 * Proposed answers for the blanks, on the page where the blanks are filled.
 *
 * Every row here is a proposal and nothing more. The Accept button calls
 * `amendWatchAction` — the same action the grid below calls when somebody
 * types into a cell — so an accepted suggestion is validated, version-checked
 * and audited identically to a hand edit, and is attributed to whoever
 * clicked rather than to the machine that proposed it.
 *
 * The evidence is given the same weight as the value, because a suggestion
 * nobody can check is a guess with a button next to it. A row from the book
 * names the stock numbers it copied; a row from Claude gives its reasoning.
 * Both are one glance.
 */

export interface GapScannerProps {
  /** Hidden outright where the reader could not act on what it finds. */
  canEdit: boolean
}

const FIELD_LABEL: Record<Suggestion['field'], string> = {
  modelName: 'Model name',
  caseSizeMm: 'Size',
  nickname: 'Nickname',
  caseMaterial: 'Material',
}

const TIDY_LABEL: Record<TidyField, string> = {
  dial: 'Dial',
  dialStyle: 'Dial style',
  caseMaterial: 'Material',
  bracelet: 'Bracelet',
}

export function GapScanner({ canEdit }: GapScannerProps) {
  const router = useRouter()
  const toast = useToast()
  const [scanning, setScanning] = useState(false)
  const [ran, setRan] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [gaps, setGaps] = useState(0)
  const [asked, setAsked] = useState(0)
  const [aiConfigured, setAiConfigured] = useState(true)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [tidy, setTidy] = useState<Tidy[]>([])
  const [applying, setApplying] = useState<string | null>(null)

  if (!canEdit) return null

  const key = (s: Suggestion) => `${s.watchId}:${s.field}`
  const tidyKey = (t: Tidy) => `tidy:${t.watchId}:${t.field}`

  async function scan() {
    setScanning(true)
    try {
      const result = await scanGapsAction()
      setRan(true)
      setNotice(result.notice ?? null)
      setGaps(result.gaps)
      setAsked(result.askedClaude)
      setAiConfigured(result.aiConfigured)
      setSuggestions(result.suggestions)
      setTidy(result.tidy)
      if (!result.ok) toast.error('The scan could not be run', result.message)
    } finally {
      setScanning(false)
    }
  }

  async function accept(suggestion: Suggestion) {
    setApplying(key(suggestion))
    try {
      const state = await amendWatchAction({
        field: 'content',
        id: suggestion.watchId,
        key: suggestion.field,
        value: suggestion.value,
      })
      if (!state.ok) {
        toast.error(`Stock ${suggestion.stockNo} could not be saved`, state.message)
        return
      }
      // Off the list, because it is no longer a gap. The grid behind this
      // reads from the server, so it needs telling.
      setSuggestions((current) => current.filter((s) => key(s) !== key(suggestion)))
      toast.success(
        `Stock ${suggestion.stockNo} updated`,
        `${FIELD_LABEL[suggestion.field]} set to ${suggestion.value}${suggestion.field === 'caseSizeMm' ? 'mm' : ''}.`,
      )
      router.refresh()
    } finally {
      setApplying(null)
    }
  }

  /**
   * A spelling fix goes through `amendWatchAction` like everything else.
   *
   * It is the same edit a person would make by typing in the cell, so it
   * gets the same validation, the same version check and the same line in
   * the audit log, attributed to whoever clicked.
   */
  async function acceptTidy(item: Tidy) {
    if (!item.value) return
    setApplying(tidyKey(item))
    try {
      const state = await amendWatchAction({
        field: 'content', id: item.watchId, key: item.field, value: item.value,
      })
      if (!state.ok) {
        toast.error(`Stock ${item.stockNo} could not be saved`, state.message)
        return
      }
      setTidy((current) => current.filter((t) => tidyKey(t) !== tidyKey(item)))
      toast.success(`Stock ${item.stockNo} updated`, `${TIDY_LABEL[item.field]} set to ${item.value}.`)
      router.refresh()
    } finally {
      setApplying(null)
    }
  }

  async function acceptAllSpellings() {
    for (const item of tidy.filter((t) => t.kind === 'spelling')) await acceptTidy(item)
  }

  async function acceptAllFromBook() {
    const fromBook = suggestions.filter((s) => s.source === 'book')
    for (const suggestion of fromBook) await accept(suggestion)
  }

  const bookCount = suggestions.filter((s) => s.source === 'book').length
  const spellingCount = tidy.filter((t) => t.kind === 'spelling').length
  const questionCount = tidy.length - spellingCount

  return (
    <section className="mb-4 rounded-md border border-border-subtle bg-surface-raised">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <Button variant="secondary" onClick={scan} disabled={scanning}>
          <Wand2 className="size-4" aria-hidden />
          {scanning ? 'Looking…' : 'Suggest what is missing'}
        </Button>
        <p className="text-caption text-content-secondary">
          Reads the reference against the rest of the book first, then asks Claude about the ones
          it has never held. Nothing is saved until you accept it.
        </p>
      </div>

      {ran && (
        <div className="border-t border-border-subtle px-4 py-3">
          {notice && (
            <p className="mb-3 text-caption text-content-secondary">
              The book was searched as normal, but Claude was not reached: {notice}.
            </p>
          )}

          {suggestions.length === 0 ? (
            <p className="text-caption text-content-secondary">{emptyMessage({ gaps, asked, aiConfigured, notice })}</p>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="text-caption text-content-secondary">
                  <span className="font-semibold text-content-primary">{suggestions.length}</span>
                  {' '}of {gaps} {gaps === 1 ? 'blank' : 'blanks'} has a proposal.
                </span>
                {bookCount > 1 && (
                  <Button variant="ghost" size="sm" onClick={acceptAllFromBook} disabled={!!applying}>
                    Accept the {bookCount} from the book
                  </Button>
                )}
              </div>

              <ul className="flex flex-col gap-1.5">
                {suggestions.map((suggestion) => (
                  <li
                    key={key(suggestion)}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border-subtle px-3 py-2"
                  >
                    <span className="font-mono text-caption text-content-secondary">
                      {suggestion.stockNo}
                    </span>
                    <span className="font-mono text-caption text-content-secondary">
                      {suggestion.reference}
                    </span>
                    <Chip tone={suggestion.source === 'book' ? 'neutral' : 'navy'}>
                      {suggestion.source === 'book' ? (
                        <BookOpen className="size-3" aria-hidden />
                      ) : (
                        <Sparkles className="size-3" aria-hidden />
                      )}
                      {suggestion.source === 'book' ? 'From the book' : 'Claude'}
                    </Chip>
                    <span className="text-caption text-content-secondary">
                      {FIELD_LABEL[suggestion.field]} →{' '}
                      <span className="font-semibold text-content-primary">
                        {suggestion.value}
                        {suggestion.field === 'caseSizeMm' ? 'mm' : ''}
                      </span>
                    </span>
                    <span className="min-w-[12rem] flex-1 text-caption text-content-tertiary">
                      {suggestion.evidence}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => accept(suggestion)}
                      disabled={applying === key(suggestion)}
                      className={cn(applying === key(suggestion) && 'opacity-60')}
                    >
                      <Check className="size-3.5" aria-hidden />
                      Accept
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {tidy.length > 0 && (
            /*
              The second half of the scan, kept visually apart from the first.

              A blank and a disagreement are different jobs. One asks "what
              is this watch?", the other asks "which of our two spellings
              wins?", and a dealer working down a single undifferentiated
              list has to re-ask themselves which kind each row is. They are
              shown together because one button should answer both — Alex
              asked for fewer steps, not more screens — and separated
              because they are read differently.
            */
            <section className="mt-4 border-t border-border-subtle pt-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h3 className="text-caption font-semibold text-content-primary">
                  Said two ways
                </h3>
                <span className="text-caption text-content-secondary">
                  {spellingCount > 0 && `${spellingCount} to align`}
                  {spellingCount > 0 && questionCount > 0 && ' · '}
                  {questionCount > 0 && `${questionCount} the shop has no entry for`}
                </span>
                {spellingCount > 1 && (
                  <Button variant="ghost" size="sm" onClick={acceptAllSpellings} disabled={!!applying}>
                    Align the {spellingCount}
                  </Button>
                )}
              </div>

              <ul className="flex flex-col gap-1.5">
                {tidy.map((item) => (
                  <li
                    key={tidyKey(item)}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border-subtle px-3 py-2"
                  >
                    <span className="font-mono text-caption text-content-secondary">{item.stockNo}</span>
                    <Chip tone={item.kind === 'spelling' ? 'neutral' : 'warning'}>
                      {item.kind === 'spelling'
                        ? <Type className="size-3" aria-hidden />
                        : <HelpCircle className="size-3" aria-hidden />}
                      {item.kind === 'spelling' ? 'Spelling' : 'Not on the list'}
                    </Chip>
                    <span className="text-caption text-content-secondary">
                      {TIDY_LABEL[item.field]}{' '}
                      <span className="line-through">{item.was}</span>
                      {item.value && (
                        <>
                          {' → '}
                          <span className="font-semibold text-content-primary">{item.value}</span>
                        </>
                      )}
                    </span>
                    <span className="min-w-[12rem] flex-1 text-caption text-content-tertiary">
                      {item.evidence}
                    </span>
                    {item.value
                      ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => acceptTidy(item)}
                          disabled={applying === tidyKey(item)}
                          className={cn(applying === tidyKey(item) && 'opacity-60')}
                        >
                          <Check className="size-3.5" aria-hidden />
                          Accept
                        </Button>
                      )
                      : (
                        /*
                          No button, deliberately. There is nothing to
                          accept: this row is a question, and answering it
                          means choosing a value in the grid below, which
                          is where the shop's own list is already offered
                          in the cell.
                        */
                        <span className="text-caption text-content-tertiary">Fix it in the row below</span>
                      )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </section>
  )
}
