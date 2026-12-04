import Anthropic from '@anthropic-ai/sdk'
import { anthropicConfigured, anthropicKey } from './ai-key-service'
import { recordUsage, spendingAllowed } from './ai-usage'
import { EFFORT, IMAGE_TYPES, TIMEOUT_MS, describeFailure } from './watch-ai'
import { coerceSeller, type SellerReading } from '@/lib/purchase-reading'
import { logger } from '@/lib/logger'

/**
 * An identity document, read on its own.
 *
 * Alex: "Need to be able to add a customer ID against a sale that scans the
 * information and adds them to the customer book."
 *
 * The purchase screen has read an Emirates ID since the intake was built,
 * and the sale screen has had the fields to hold one — kind, number,
 * issuer, expiry — and an upload that files the document against the
 * buyer. What it did not have was the reading, so somebody stood at the
 * counter typing fifteen digits off a card they were already holding up to
 * a camera.
 *
 * ## Why this is its own service and not a call into the purchase one
 *
 * A sale has no watch to read. `readPurchasePhotos` sends the stock
 * intake's whole schema and prompt — dial, bracelet, case material,
 * reference, serial — and asks the model to fill them from a photograph of
 * somebody's residence card. That is tokens spent on questions with no
 * answers, and a reader given fields it cannot fill is a reader looking for
 * somewhere to put a number.
 *
 * What is shared is the part worth sharing: the description of each field
 * and the discipline about not guessing a digit, both imported from the
 * purchase reader rather than copied, so the two cannot drift into
 * disagreeing about what an Emirates ID is.
 */

/**
 * Named here rather than imported, although it is the same model as the
 * purchase intake's today.
 *
 * `tests/ai-spend.test.ts` reads this line out of every service that spends
 * and checks it against the price table, so a bill can be read. An imported
 * constant is invisible to that check — and which model reads a customer's
 * identity document is a decision worth stating in the file that makes it.
 */
const MODEL = 'claude-opus-5-5'

/** One document, or a document photographed front and back. */
const MAX_IMAGES = 3

export interface IdentityResult {
  seller: SellerReading | null
  /** Why there is nothing, in a sentence somebody can act on. */
  error: string | null
  /** Whether there was a key to ask with, so "not read" reads differently. */
  configured: boolean
}

/** Keys issued against a person must name their workspace; see invoice-ai. */
function workspaceHeaders(): Record<string, string> | undefined {
  const workspace = process.env.ANTHROPIC_WORKSPACE_ID?.trim()
  return workspace ? { 'anthropic-workspace-id': workspace } : undefined
}

export async function readIdentityDocument(
  images: { mimeType: string; buffer: ArrayBuffer }[],
): Promise<IdentityResult> {
  const { ID_PROPERTIES, ID_GUIDANCE } = await import('./purchase-intake-ai')

  const configured = await anthropicConfigured()
  if (!configured) return { seller: null, error: null, configured: false }

  const usable = images.filter((image) => IMAGE_TYPES.has(image.mimeType)).slice(0, MAX_IMAGES)
  if (usable.length === 0) {
    return { seller: null, error: 'that file could not be read as an image', configured }
  }

  // Before the images are encoded, let alone sent: a ceiling checked after
  // the money is spent is a report, not a ceiling.
  const budget = await spendingAllowed()
  if (!budget.allowed) return { seller: null, error: budget.reason, configured }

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
  content.push({ type: 'text', text: 'Record this document by calling record_identity.' })

  const client = new Anthropic({
    apiKey: await anthropicKey(),
    timeout: TIMEOUT_MS,
    maxRetries: 1,
    defaultHeaders: workspaceHeaders(),
  })

  try {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4_000,
      output_config: { effort: EFFORT },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: `You read identity documents for a watch dealer in Dubai, so that a customer's record can be filed against their paperwork.\n${ID_GUIDANCE}`,
      tools: [{
        name: 'record_identity',
        description: 'Record what this identity document says about the person it belongs to.',
        strict: true,
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ...ID_PROPERTIES },
          required: Object.keys(ID_PROPERTIES),
        },
      }],
      messages: [{ role: 'user', content }],
    })

    const call = response.content.find((block) => block.type === 'tool_use')
    if (!call || call.name !== 'record_identity') {
      const reason = response.stop_reason === 'refusal'
        ? 'the request was declined'
        : `no reading came back (stopped: ${response.stop_reason})`
      logger.warn('identity reading returned no tool call', { stopReason: response.stop_reason })
      await recordUsage({
        feature: 'identity',
        model: MODEL,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        ok: false,
        error: reason,
      })
      return { seller: null, error: reason, configured }
    }

    const seller = coerceSeller(call.input)

    await recordUsage({
      feature: 'identity',
      model: MODEL,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      ok: true,
    })
    /*
     * What came back, never what it said. An identity number in a log is
     * an identity number in every copy of that log, and this one is read
     * precisely because it is the fact worth protecting.
     */
    logger.info('identity document read', {
      images: usable.length,
      gotName: Boolean(seller.lastName),
      gotIdNumber: Boolean(seller.idNumber),
      suspect: seller.idNumberSuspect,
    })

    return { seller, error: null, configured }
  } catch (error) {
    /*
     * Survivable, every one of them. The fields are on the screen and the
     * person can type — this is a head start, never a gate.
     */
    const reason = await describeFailure(error)
    logger.warn('identity reading failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    await recordUsage({ feature: 'identity', model: MODEL, ok: false, error: reason })
    return { seller: null, error: reason, configured }
  }
}
