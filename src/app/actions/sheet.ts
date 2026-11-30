'use server'
import { requireCapability } from '@/server/auth/session'
import {
  forgetSheetSettings, saveSheetSettings, sheetStatus, testSheet,
} from '@/server/services/google-sheets'

/**
 * Connecting the purchases sheet.
 *
 * `settings:manage`, which is the owner's, for the same reason the
 * Anthropic key is: this stores a credential that lets the system write
 * into somebody's Google account.
 */
export async function saveSheetAction(form: FormData) {
  const actor = await requireCapability('settings:manage')
  return saveSheetSettings({
    clientEmail: String(form.get('clientEmail') ?? ''),
    privateKey: String(form.get('privateKey') ?? ''),
    spreadsheetId: String(form.get('spreadsheetId') ?? ''),
  }, actor)
}

export async function testSheetAction() {
  await requireCapability('settings:manage')
  return testSheet()
}

export async function forgetSheetAction() {
  const actor = await requireCapability('settings:manage')
  await forgetSheetSettings(actor)
  return { ok: true as const }
}

export async function sheetStatusAction() {
  await requireCapability('settings:manage')
  return sheetStatus()
}
