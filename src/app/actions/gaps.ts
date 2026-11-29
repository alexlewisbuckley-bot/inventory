'use server'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import { findWatches } from '@/server/repositories/watch-repository'
import { shopVocabulary } from '@/server/services/shopify-service'
import { gapAiConfigured, suggestFromClaude } from '@/server/services/gap-ai'
import { suggestFromBook, unresolved, storable, type GapRow, type Suggestion } from '@/lib/gap-suggestions'
import { tidyProposals, type Tidy, type TidyRow } from '@/lib/vocabulary-tidy'
import { HELD_STATUSES } from '@/lib/enums'
import { logger } from '@/lib/logger'

/**
 * Looking for answers to the blanks on the content page.
 *
 * Read-only, deliberately and completely. It reads the book, reads the shop's
 * vocabulary, and returns proposals; accepting one goes back through
 * `amendWatchAction`, the same path as typing into the cell, so a suggestion
 * is validated, version-checked and written to the audit log exactly as a
 * person's own edit is. There is no route by which this writes to a watch,
 * which is the property worth having rather than the convenient one.
 */

export interface GapScanResult {
  ok: boolean
  suggestions: Suggestion[]
  /** How many blanks there were, so "none found" reads differently from "none left". */
  gaps: number
  /** Whether Claude was asked at all — unconfigured key, or nothing left to ask about. */
  askedClaude: number
  /**
   * Whether there is a key to ask with.
   *
   * Without this the page cannot tell "Claude looked and would not commit"
   * from "Claude was never asked", and it has been saying the first about
   * both: `suggestFromClaude` returns early and silently when there is no
   * key, by design, so the only line left to print blamed the confidence of
   * an answer nobody requested.
   */
  aiConfigured: boolean
  /**
   * Words in the book that disagree with how the rest of it is written.
   *
   * Not blanks — these fields have values. Alex: "make sure things are
   * spoken about in the same way ... standerdise any language and
   * termeonly to keep all data clean." Free: no key, no tokens, the book
   * and the vocabulary the push already reads.
   */
  tidy: Tidy[]
  /** A reason the AI half produced nothing, shown rather than swallowed. */
  notice?: string
  message?: string
}

export async function scanGapsAction(): Promise<GapScanResult> {
  // The same capability the page itself asks for. Reading the book and the
  // shop's own lists tells somebody nothing they could not already see on the
  // grid below.
  const actor = await requireCapability('watch:update')
  // An API call per press, so the mutation budget rather than a read one.
  rateLimit({ key: `mutate:${actor.id}`, ...LIMITS.mutation })

  try {
    const [result, vocabulary] = await Promise.all([
      findWatches({
        status: [...HELD_STATUSES],
        sort: 'stockNo',
        dir: 'asc',
        page: 1,
        perPage: 200,
        includeDeleted: false,
      }),
      shopVocabulary(),
    ])

    const rows: GapRow[] = result.items.map((watch) => ({
      id: watch.id,
      stockNo: watch.stockNo,
      brandName: watch.brandName,
      model: watch.model,
      modelName: watch.modelName,
      caseSizeMm: watch.caseSizeMm,
      nickname: watch.nickname,
      caseMaterial: watch.caseMaterial,
    }))

    const spoken: TidyRow[] = result.items.map((watch) => ({
      id: watch.id,
      stockNo: watch.stockNo,
      dial: watch.dial,
      dialStyle: watch.dialStyle,
      caseMaterial: watch.caseMaterial,
      bracelet: watch.bracelet,
    }))

    // The book first, always. It is free, it is instant, and its evidence is
    // records the business wrote itself.
    const fromBook = suggestFromBook(rows)
    const left = unresolved(rows, fromBook)
    const gaps = fromBook.length + left.reduce((n, entry) => n + entry.fields.length, 0)

    const ai = await suggestFromClaude(left, vocabulary.choices)
    const aiConfigured = await gapAiConfigured()

    // A size the shop has no entry for would be accepted, written, and change
    // nothing on the card, because the push drops an unmatched one in
    // silence. Checked for both tiers: the book can hold a size the shop
    // never had an entry created for just as easily as Claude can name one.
    const offered = [...fromBook, ...ai.suggestions].filter((suggestion) =>
      storable(suggestion.value, suggestion.field, vocabulary.choices),
    )

    // Free, and so never gated on the key or the budget: this reads the
    // book against the vocabulary the push already fetched.
    const tidy = tidyProposals(spoken, vocabulary.choices)

    logger.info('gap scan', {
      held: rows.length,
      gaps,
      fromBook: fromBook.length,
      fromClaude: ai.suggestions.length,
      offered: offered.length,
      tidy: tidy.length,
    })

    return {
      ok: true,
      suggestions: offered,
      tidy,
      gaps,
      askedClaude: ai.asked,
      aiConfigured,
      notice: ai.error ?? undefined,
    }
  } catch (error) {
    logger.error('gap scan failed', { error: (error as Error).message })
    return {
      ok: false,
      suggestions: [],
      tidy: [],
      gaps: 0,
      askedClaude: 0,
      aiConfigured: false,
      message: 'The scan could not be run. Nothing has been changed.',
    }
  }
}
