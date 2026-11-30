import { createSign } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { storedSecrets } from '../db/schema'
import { open, seal } from '../auth/secret-box'
import { recordAudit } from './audit'
import { sheetHeader, sheetRow, spreadsheetIdFrom, type SheetPurchase } from '@/lib/purchase-sheet'
import { logger } from '@/lib/logger'
import type { SessionUser } from '../auth/session'

/**
 * Appending a purchase to a Google Sheet.
 *
 * Alex: "Can we connect purchases to a google sheet so every input goes
 * into a google sheet?"
 *
 * Through a service account rather than an Apps Script webhook, and not
 * because it is nicer: `script.google.com` is refused by this
 * deployment's egress policy, while `sheets.googleapis.com` and
 * `oauth2.googleapis.com` are both reachable. The route that works is
 * the one that works.
 *
 * ## No SDK
 *
 * Google's own client is large, pulls a tree of dependencies, and all of
 * it would be in service of two HTTP requests. A service account token is
 * a JWT signed with RS256, and Node signs RS256 — so this is sixty lines
 * instead of a megabyte, and nothing in the supply chain that is not
 * already here.
 *
 * ## It can never break a purchase
 *
 * The sheet is a copy. The purchase is the record. Every failure here is
 * caught, logged and swallowed: a watch bought from somebody standing at
 * the counter must not fail to save because Google was slow, and a dealer
 * must never be told their purchase did not go through when it did.
 */

const SECRET_NAME = 'google-sheets'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets'

/** The tab rows are appended to, created by hand once. */
const RANGE = 'Purchases!A:O'

export interface SheetSettings {
  /** The service account's own address, which the sheet must be shared with. */
  clientEmail: string
  /** The PEM private key out of the service account's JSON. */
  privateKey: string
  spreadsheetId: string
}

export interface SheetStatus {
  configured: boolean
  /** Safe to show: enough to recognise the account, worth nothing alone. */
  clientEmail: string | null
  spreadsheetId: string | null
  updatedAt: Date | null
}

/** What is stored, sealed, as one blob. */
interface StoredSettings extends SheetSettings { }

async function stored(): Promise<StoredSettings | null> {
  try {
    const [row] = await db.select({ secret: storedSecrets.secret })
      .from(storedSecrets).where(eq(storedSecrets.name, SECRET_NAME)).limit(1)
    if (!row) return null
    const plain = open(row.secret)
    if (!plain) return null
    const parsed = JSON.parse(plain) as StoredSettings
    return parsed.clientEmail && parsed.privateKey && parsed.spreadsheetId ? parsed : null
  } catch (error) {
    logger.warn('google sheet settings could not be read', {
      error: (error as Error).message,
    })
    return null
  }
}

export async function sheetStatus(): Promise<SheetStatus> {
  const [row] = await db.select({ secret: storedSecrets.secret, updatedAt: storedSecrets.updatedAt })
    .from(storedSecrets).where(eq(storedSecrets.name, SECRET_NAME)).limit(1)
  const settings = await stored()
  return {
    configured: Boolean(settings),
    clientEmail: settings?.clientEmail ?? null,
    spreadsheetId: settings?.spreadsheetId ?? null,
    updatedAt: row?.updatedAt ?? null,
  }
}

/**
 * Save the connection.
 *
 * The private key is sealed in the same store as the Anthropic key and
 * the explorer keys, for the reason that store exists: a key in an
 * environment variable is read when the application is built, so changing
 * it does nothing until the next deploy — which is the least obvious way
 * for one of these to stop, because everything looks configured while the
 * running copy holds the old value.
 */
export async function saveSheetSettings(
  input: { clientEmail: string; privateKey: string; spreadsheetId: string },
  actor: SessionUser,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const spreadsheetId = spreadsheetIdFrom(input.spreadsheetId)
  if (!spreadsheetId) {
    return { ok: false, message: 'That does not look like a Google Sheet link or id.' }
  }
  const clientEmail = input.clientEmail.trim()
  if (!clientEmail.includes('@')) {
    return { ok: false, message: 'The service account address is the one ending gserviceaccount.com.' }
  }

  /*
   * Newlines, which is how this goes wrong for everybody.
   *
   * The key arrives inside a JSON file where its line breaks are the two
   * characters backslash-n. Pasted into a text box they usually stay that
   * way, and an RS256 signature over a key with literal backslash-n in it
   * fails with an error about the PEM that tells nobody anything.
   */
  const privateKey = input.privateKey.replace(/\\n/g, '\n').trim()
  if (!privateKey.includes('BEGIN PRIVATE KEY')) {
    return { ok: false, message: 'That is not a private key — copy the whole "private_key" value, BEGIN line and all.' }
  }

  const payload = seal(JSON.stringify({ clientEmail, privateKey, spreadsheetId }))
  await db.insert(storedSecrets)
    .values({
      name: SECRET_NAME,
      secret: payload,
      // Safe to show on the settings screen, and worth nothing on its own.
      hint: clientEmail,
      updatedAt: new Date(),
      updatedBy: actor.id,
    })
    .onConflictDoUpdate({
      target: storedSecrets.name,
      set: { secret: payload, hint: clientEmail, updatedAt: new Date(), updatedBy: actor.id },
    })

  await recordAudit({
    entityType: 'Setting', entityId: SECRET_NAME, action: 'UPDATE', actorId: actor.id,
    summary: `Google Sheet connected for purchases (${clientEmail})`,
  })
  return { ok: true }
}

export async function forgetSheetSettings(actor: SessionUser): Promise<void> {
  await db.delete(storedSecrets).where(eq(storedSecrets.name, SECRET_NAME))
  await recordAudit({
    entityType: 'Setting', entityId: SECRET_NAME, action: 'DELETE', actorId: actor.id,
    summary: 'Google Sheet disconnected from purchases',
  })
}

const base64url = (input: Buffer | string): string =>
  Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * A service account access token, which is a signed assertion exchanged
 * for one.
 *
 * Short-lived and not cached. A token lasts an hour and a purchase takes
 * a minute, so caching would save one request per watch bought and add a
 * class of bug — a stale token held across a key change — that is much
 * harder to see than an extra round trip.
 */
/**
 * The signed assertion, built apart from the request that spends it.
 *
 * Exported and pure so it can be checked without Google. There are no
 * service account credentials in development, so the exchange itself
 * cannot be exercised — but the half that is this system's own work can
 * be: a throwaway key pair, a signature, and a verification against the
 * public half. That is the difference between "it should sign correctly"
 * and knowing it does.
 */
export function signedAssertion(
  settings: Pick<StoredSettings, 'clientEmail' | 'privateKey'>,
  now = Math.floor(Date.now() / 1000),
): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claim = base64url(JSON.stringify({
    iss: settings.clientEmail,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    // An hour, which is Google's maximum. The token is thrown away long
    // before that; what matters is that it is not in the past by the time
    // the request lands.
    exp: now + 3600,
  }))

  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claim}`)
  return `${header}.${claim}.${base64url(signer.sign(settings.privateKey))}`
}

async function accessToken(settings: StoredSettings): Promise<string> {
  const assertion = signedAssertion(settings)

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })

  if (!response.ok) {
    const detail = await response.text()
    throw new Error(`token refused (${response.status}): ${detail.slice(0, 200)}`)
  }
  const payload = await response.json() as { access_token?: string }
  if (!payload.access_token) throw new Error('no access token came back')
  return payload.access_token
}

async function append(settings: StoredSettings, rows: string[][]): Promise<void> {
  const token = await accessToken(settings)
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${settings.spreadsheetId}`
    + `/values/${encodeURIComponent(RANGE)}:append`
    + '?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS'

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ values: rows }),
  })

  if (!response.ok) {
    const detail = await response.text()
    throw new Error(`append refused (${response.status}): ${detail.slice(0, 200)}`)
  }
}

/**
 * Put one purchase in the sheet.
 *
 * Never throws. See the note at the top: the sheet is a copy and the
 * purchase is the record, so this reports what happened and leaves the
 * caller's work alone.
 */
export async function appendPurchase(purchase: SheetPurchase): Promise<
  { sent: true } | { sent: false; reason: string | null }
> {
  const settings = await stored()
  // Not configured is not a failure. Most deployments will never set this
  // up, and a log line per purchase saying so would be noise.
  if (!settings) return { sent: false, reason: null }

  try {
    await append(settings, [sheetRow(purchase)])
    logger.info('purchase appended to the sheet', { invoiceNo: purchase.invoiceNo })
    return { sent: true }
  } catch (error) {
    const reason = (error as Error).message
    logger.warn('purchase could not be appended to the sheet', {
      invoiceNo: purchase.invoiceNo, reason,
    })
    return { sent: false, reason }
  }
}

/**
 * Write the headings, and prove the connection in the only way that counts.
 *
 * A "test connection" button that checks the credentials parse tells
 * somebody their key is well-formed. This writes an actual row to the
 * actual sheet, which is the thing they are about to rely on — and the
 * commonest failure is not a bad key at all, it is forgetting to share
 * the sheet with the service account, which only a real write catches.
 */
export async function testSheet(): Promise<{ ok: boolean; message: string }> {
  const settings = await stored()
  if (!settings) return { ok: false, message: 'No sheet is connected yet.' }

  try {
    await append(settings, [sheetHeader()])
    return { ok: true, message: 'Connected — the column headings are in the sheet.' }
  } catch (error) {
    const reason = (error as Error).message
    return {
      ok: false,
      message: /403|PERMISSION_DENIED/.test(reason)
        // By far the commonest, and the one nobody guesses.
        ? `Google refused it. Share the sheet with ${settings.clientEmail} as an Editor.`
        : reason,
    }
  }
}
