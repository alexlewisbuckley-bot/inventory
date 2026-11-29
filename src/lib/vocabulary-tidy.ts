/**
 * The same thing, said the same way.
 *
 * Alex: "It could also make sure things are spoken about in the same way and
 * look at dials an use the best language and standerdise any language and
 * termeonly to keep all data clean."
 *
 * The book holds five watches in "Steel & Yellow gold" and one in "Steel and
 * gold". Two dealers typing on two days, and the cost is not untidiness: it
 * is a filter that finds five of the six, a trade sheet that reads like two
 * businesses, and a Shopify push that files the odd one nowhere.
 *
 * ## What this will and will not touch
 *
 * The obvious implementation — run `alias()` over the book — would be
 * actively destructive, and it is worth saying why in full, because it looks
 * right.
 *
 * `ALIASES` is a COARSENER for the storefront's filter, not a canonical
 * spelling. It maps "Olive green" to "Green" so that a browser clicking
 * Green finds the watch, and `shopify-metafields` says so in as many words:
 * "The shade is not lost. It stays on the record, in the listing copy and in
 * the trade catalogue; only the thing the storefront files it under is
 * coarsened." Writing that mapping back into the book would throw away the
 * olive, the D-Blue and the mother-of-pearl — the detail a dealer sells on —
 * to make a filter tidier. The filter is already tidy. It is tidied on the
 * way out.
 *
 * So this standardises only what can be changed without losing anything:
 *
 *   SPELLING   Two records that say the same words differently. "oyster" and
 *              "Oyster"; "Steel and Yellow gold" and "Steel & Yellow gold".
 *              Same words, same meaning, one of them is just typed
 *              differently. Aligning them loses nothing at all.
 *
 *   UNLISTED   A value the shop's own vocabulary has no entry for. Not
 *              corrected — reported. "Steel and gold" is not a misspelling
 *              of "Steel & Yellow gold": it might be rose. Guessing which
 *              would be exactly the invention this system refuses
 *              everywhere else, so it is put in front of a person instead.
 *
 * Free in both cases. No API key, no tokens, no network: the book and the
 * vocabulary the push already reads.
 */

/** The fields that carry house vocabulary rather than free prose. */
export type TidyField = 'dial' | 'dialStyle' | 'caseMaterial' | 'bracelet'

export const TIDY_FIELDS: readonly TidyField[] = ['dial', 'dialStyle', 'caseMaterial', 'bracelet']

export interface TidyRow {
  id: string
  stockNo: number
  dial: string | null
  dialStyle: string | null
  caseMaterial: string | null
  bracelet: string | null
}

export interface Tidy {
  watchId: string
  stockNo: number
  field: TidyField
  /** What the record says now. */
  was: string
  /** What to write instead, or null where this is a question rather than a fix. */
  value: string | null
  /**
   * `spelling` is safe to accept without thinking — the same words, typed
   * one way rather than another. `unlisted` is a question for a person.
   */
  kind: 'spelling' | 'unlisted'
  evidence: string
}

/** Which shop list backs each field, for checking a value against. */
const LIST_FOR: Record<TidyField, string> = {
  dial: 'dial',
  dialStyle: 'dial_style',
  caseMaterial: 'material',
  bracelet: 'bracelet',
}

/**
 * The key two spellings of one value share.
 *
 * Case, spacing and punctuation go, and "and" collapses onto "&", because
 * those are the ways the same words get typed differently. Nothing else
 * does: "Steel and gold" and "Steel & Yellow gold" keep different keys,
 * because `yellow` is a word one of them does not contain and this has no
 * business deciding it was meant.
 */
export function vocabularyKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/\band\b/g, '&')
    .replace(/[^a-z0-9&]+/g, ' ')
    .replace(/\s*&\s*/g, '&')
    .trim()
    .replace(/\s+/g, ' ')
}

/** What a field says on a row, trimmed, or null where it says nothing. */
function valueOn(row: TidyRow, field: TidyField): string | null {
  return row[field]?.trim() || null
}

/**
 * The spelling to settle on, and where the authority for it comes from.
 *
 * The shop's own list wins where it has a matching entry, because that is
 * the spelling the website, the filters and the trade catalogue already
 * use — agreeing with it is what makes the book and the shop one vocabulary
 * rather than two.
 *
 * Failing that, the book's own majority wins. Five records against one is
 * evidence about how this business writes; a tie is not, and a tie is left
 * alone rather than broken alphabetically. Nobody wants a worklist item
 * that flips direction next week.
 */
function settleOn(spellings: Map<string, number>, listed: string | undefined): string | null {
  if (listed) return listed

  let best: string | null = null
  let bestCount = 0
  let tied = false
  for (const [spelling, count] of spellings) {
    if (count > bestCount) { best = spelling; bestCount = count; tied = false }
    else if (count === bestCount) tied = true
  }
  /*
   * A tie is not evidence. One each is not a majority, and a proposal that
   * flips direction the moment somebody buys another watch is worse than no
   * proposal: it teaches people that accepting these settles nothing.
   *
   * A single record needs no guard of its own, though an early draft had
   * one. Where a spelling is the only one of its key, it IS the majority,
   * so the caller finds `settled === value` and says nothing — a mutation
   * test caught the line doing no work and it has gone rather than stayed
   * as decoration.
   */
  return tied ? null : best
}

/**
 * Every value in the book that disagrees with how the rest of it is written.
 *
 * Read-only, like every other proposal in this system: it returns what to
 * change and the evidence for it, and nothing reaches a watch until somebody
 * accepts it through the same path as typing into the cell.
 */
export function tidyProposals(rows: TidyRow[], choices: Record<string, string[]>): Tidy[] {
  const out: Tidy[] = []

  for (const field of TIDY_FIELDS) {
    const list = choices[LIST_FOR[field]] ?? []
    const listedByKey = new Map(list.map((entry) => [vocabularyKey(entry), entry]))

    // How this field is spelled across the book, and how often each way.
    const spellingsByKey = new Map<string, Map<string, number>>()
    for (const row of rows) {
      const value = valueOn(row, field)
      if (!value) continue
      const key = vocabularyKey(value)
      const spellings = spellingsByKey.get(key) ?? new Map<string, number>()
      spellings.set(value, (spellings.get(value) ?? 0) + 1)
      spellingsByKey.set(key, spellings)
    }

    for (const row of rows) {
      const value = valueOn(row, field)
      if (!value) continue
      const key = vocabularyKey(value)
      const listed = listedByKey.get(key)
      const settled = settleOn(spellingsByKey.get(key)!, listed)

      if (settled && settled !== value) {
        out.push({
          watchId: row.id,
          stockNo: row.stockNo,
          field,
          was: value,
          value: settled,
          kind: 'spelling',
          evidence: listed
            ? `The shop files this as “${settled}”. Same words, one spelling.`
            : `The rest of the book writes it “${settled}”. Same words, one spelling.`,
        })
        continue
      }

      /*
       * Only worth reporting when there is a vocabulary to be absent from.
       * An unreachable shop is not evidence that a value is wrong, and a
       * worklist that fills up whenever Shopify is down is a worklist people
       * stop opening.
       */
      if (!listed && list.length > 0) {
        out.push({
          watchId: row.id,
          stockNo: row.stockNo,
          field,
          was: value,
          value: null,
          kind: 'unlisted',
          evidence: `The shop has no ${field === 'caseMaterial' ? 'material' : field} called “${value}”,`
            + ' so the website will file this watch under none. Pick the one you mean.',
        })
      }
    }
  }

  return out
}
