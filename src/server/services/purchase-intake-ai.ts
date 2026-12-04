import Anthropic from '@anthropic-ai/sdk'
import { anthropicConfigured, anthropicKey } from './ai-key-service'
import { recordUsage, spendingAllowed } from './ai-usage'
import {
  EFFORT, IMAGE_TYPES, TIMEOUT_MS, WATCH_SYSTEM, WATCH_TOOL,
  coerceReading, describeFailure, type WatchReading,
} from './watch-ai'
import { coerceSeller, type SellerReading } from '@/lib/purchase-reading'
import { logger } from '@/lib/logger'

/**
 * Everything on the counter, read in one pass.
 *
 * Alex: "lead with drag and drop for ID & Watch & Card images that
 * identify everything that is needed."
 *
 * A retail purchase has three documents in front of the dealer and
 * between them they carry almost every field on the form: the Emirates ID
 * has the seller's name, their number, their nationality and its expiry;
 * the warranty card has the reference, the serial and the year; the watch
 * itself has the dial, the metal and the bracelet. Typing all of that off
 * photographs on the same screen is transcription.
 *
 * ## One call, not two
 *
 * The obvious build is a watch reader and an ID reader side by side. That
 * sends every image twice — once to each — because neither knows in
 * advance which picture is which, and the images are far and away the
 * expensive part of the request.
 *
 * So the model is shown all of them once and asked to say what each one
 * is as well as what it says. It is also the more accurate arrangement:
 * an Emirates ID is obviously not a wristwatch, and a reader that can see
 * all three has no way to mistake the card's serial for a document number.
 *
 * The watch half is `watch-ai`'s own prompt and schema, imported rather
 * than copied. The reasoning in it — transcribe character by character,
 * never infer from the model, a gap beats an invention — is the valuable
 * part, and a second copy of it would drift.
 */

/**
 * Named here rather than imported from the watch reader, although it is
 * the same model today.
 *
 * `tests/ai-spend.test.ts` reads this line out of every service that
 * spends and checks the model against the price table, so that a bill can
 * be read. An imported constant is one source of truth and is also
 * invisible to that check — and which model reads a customer's identity
 * document is a decision worth stating in the file that makes it, not one
 * to inherit silently from a neighbour.
 */
const MODEL = 'claude-opus-5-5'

/** The same ceiling the stock intake uses: three documents, not an album. */
const MAX_IMAGES = 8

export interface PurchaseReading {
  watch: WatchReading
  seller: SellerReading
}

export interface PurchaseIntakeResult {
  reading: PurchaseReading | null
  error: string | null
  /** Whether there was a key to ask with, so "not read" reads differently. */
  configured: boolean
}

const absentAsEmpty = (description: string) => ({
  type: 'string' as const,
  description: `${description} Empty string if the photographs do not show it.`,
})

/**
 * What an identity document gives up, and nothing beyond it.
 *
 * The same discipline as the watch half, for a stronger reason. A wrong
 * dial colour is an embarrassment; a wrong digit in an identity number is
 * a record that cannot be matched to a person afterwards, which is the
 * one thing it was kept for. So a character that cannot be read leaves
 * the whole field empty.
 */
export const ID_PROPERTIES = {
  firstName: absentAsEmpty('Given name(s) exactly as printed on the document.'),
  lastName: absentAsEmpty('Family name exactly as printed on the document.'),
  idNumber: absentAsEmpty(
    'The identity number exactly as printed, digits only or with its dashes. '
    + 'An Emirates ID is fifteen digits beginning 784. Do not guess an obscured digit — '
    + 'leave the whole field empty instead, because a number that is nearly right '
    + 'cannot be matched to anybody and looks as though it can.',
  ),
  nationality: absentAsEmpty('Nationality as printed, e.g. "United Kingdom", "India".'),
  expiresOn: absentAsEmpty(
    'Expiry date as printed, in YYYY-MM-DD. Empty if the document does not show one.',
  ),
  documentKind: {
    type: 'string' as const,
    description:
      'Which document this is: EMIRATES_ID for a UAE Resident Identity Card, PASSPORT, '
      + 'DRIVING_LICENCE, NATIONAL_ID for another country\'s card, RESIDENCE_PERMIT, '
      + 'or OTHER. Empty string if no identity document was supplied.',
  },
} as const

function intakeTool(): Anthropic.Beta.BetaTool {
  const watch = WATCH_TOOL.input_schema.properties as Record<string, unknown>
  const watchRequired = (WATCH_TOOL.input_schema as { required?: string[] }).required ?? []

  return {
    name: 'record_intake',
    description:
      'Record what these photographs show: the watch being bought, its warranty card, '
      + 'and the identity document of the person selling it.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        // The watch half, exactly as the stock intake asks for it, minus
        // the image kinds — those are asked once for all the images below.
        ...Object.fromEntries(Object.entries(watch).filter(([key]) => key !== 'imageKinds')),
        ...ID_PROPERTIES,
        imageKinds: {
          type: 'array',
          description:
            'Exactly one entry per image supplied, in the same order: WATCH for a picture of '
            + 'the watch itself, CARD for a warranty or guarantee card, DOCUMENT for an '
            + 'identity document or any other paperwork.',
          items: { type: 'string', enum: ['WATCH', 'TRADE', 'CARD', 'DOCUMENT'] },
        },
      },
      required: [
        ...watchRequired.filter((key) => key !== 'imageKinds'),
        ...Object.keys(ID_PROPERTIES),
        'imageKinds',
      ],
    },
  }
}

/**
 * How to read an identity document, said once.
 *
 * Exported because the sale screen reads one too, without a watch beside
 * it — see `identity-ai`. Two copies of this would drift, and the thing
 * they would drift about is whether to guess an obscured digit.
 */
export const ID_GUIDANCE = `
- Read the name, the identity number, the nationality and the expiry date exactly as printed. Transcribe the number character by character; an Emirates ID is fifteen digits beginning 784.
- If a digit is obscured, reflected or cut off, leave the whole number empty and say so. A number that is nearly right cannot be matched to anybody afterwards, and it looks as though it can.
- An identity number and a watch's serial are different things on different documents. Never put one in the other's field.`

const SYSTEM = `${WATCH_SYSTEM}

You are also being shown the identity document of the private seller the watch is being bought from — usually a UAE Resident Identity Card, which is what an Emirates ID is.
${ID_GUIDANCE}
- If no identity document is among the photographs, leave every seller field empty. That is a normal way to start — the dealer may be photographing the watch before the customer has handed their card over — and it is not a problem with the photographs.`

/** Keys issued against a person must name their workspace; see invoice-ai. */
function workspaceHeaders(): Record<string, string> | undefined {
  const workspace = process.env.ANTHROPIC_WORKSPACE_ID?.trim()
  return workspace ? { 'anthropic-workspace-id': workspace } : undefined
}

export async function readPurchasePhotos(
  images: { mimeType: string; buffer: ArrayBuffer }[],
): Promise<PurchaseIntakeResult> {
  const configured = await anthropicConfigured()
  if (!configured) return { reading: null, error: null, configured: false }

  const usable = images.filter((image) => IMAGE_TYPES.has(image.mimeType)).slice(0, MAX_IMAGES)
  if (usable.length === 0) {
    return { reading: null, error: 'none of those files could be read as images', configured }
  }

  // Before the images are encoded, let alone sent: a ceiling checked after
  // the money is spent is a report, not a ceiling.
  const budget = await spendingAllowed()
  if (!budget.allowed) return { reading: null, error: budget.reason, configured }

  const content: Anthropic.Beta.BetaContentBlockParam[] = []
  usable.forEach((image, index) => {
    content.push({ type: 'text', text: `Image ${index + 1} of ${usable.length}:` })
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: image.mimeType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
        data: Buffer.from(image.buffer).toString('base64'),
      },
    })
  })
  content.push({ type: 'text', text: 'Record this purchase by calling record_intake.' })

  const client = new Anthropic({
    apiKey: await anthropicKey(),
    timeout: TIMEOUT_MS,
    maxRetries: 1,
    defaultHeaders: workspaceHeaders(),
  })

  try {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16_000,
      output_config: { effort: EFFORT },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      tools: [intakeTool()],
      messages: [{ role: 'user', content }],
    })

    const call = response.content.find((block) => block.type === 'tool_use')
    if (!call || call.name !== 'record_intake') {
      const reason = response.stop_reason === 'refusal'
        ? 'the request was declined'
        : `no reading came back (stopped: ${response.stop_reason})`
      logger.warn('purchase intake returned no tool call', { stopReason: response.stop_reason })
      await recordUsage({
        feature: 'purchase-intake',
        model: MODEL,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        ok: false,
        error: reason,
      })
      return { reading: null, error: reason, configured }
    }

    /*
     * Both halves off the one set of arguments.
     *
     * `coerceReading` is the stock intake's own, so a year or a case size
     * means exactly what it means everywhere else; `coerceSeller` is pure
     * and tested beside it.
     */
    const watch = coerceReading(call.input, usable.length)
    const seller = coerceSeller(call.input)

    await recordUsage({
      feature: 'purchase-intake',
      model: MODEL,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      ok: true,
    })
    logger.info('purchase read from photographs', {
      images: usable.length,
      gotReference: Boolean(watch?.model),
      gotSerial: Boolean(watch?.serial),
      gotSeller: Boolean(seller.lastName),
      gotIdNumber: Boolean(seller.idNumber),
    })

    if (!watch) return { reading: null, error: 'the reading could not be understood', configured }
    return { reading: { watch, seller }, error: null, configured }
  } catch (error) {
    /*
     * Survivable, every one of them. The form is already on screen and
     * the person can type — which is the whole reason this feature is a
     * head start rather than a gate.
     */
    const reason = await describeFailure(error)
    logger.warn('purchase intake failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    await recordUsage({ feature: 'purchase-intake', model: MODEL, ok: false, error: reason })
    return { reading: null, error: reason, configured }
  }
}
