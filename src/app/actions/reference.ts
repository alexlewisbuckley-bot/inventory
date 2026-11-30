'use server'
import { revalidatePath } from 'next/cache'
import { requireCapability } from '@/server/auth/session'
import {
  createSupplier, updateSupplier, deleteSupplier,
  createLocation, updateLocation, deleteLocation,
  createOwner, updateOwner, deleteOwner,
} from '@/server/services/reference-service'
import { supplierSchema, locationSchema, ownerSchema, fieldErrors } from '@/lib/validation'
import { describeDbError, isAppError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { ActionState } from './auth'

function toState(error: unknown, fallback: string): ActionState {
  if (isAppError(error)) {
    return { ok: false, message: error.message, errors: error.details as Record<string, string> | undefined }
  }
  // A constraint the person can do something about, rather than the fallback.
  const described = describeDbError(error)
  if (described) return { ok: false, message: described }
  logger.error(fallback, { error: (error as Error).message })
  return { ok: false, message: fallback }
}

// --- Suppliers -------------------------------------------------------------

export async function saveSupplierAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireCapability('supplier:manage')
  const id = formData.get('id')?.toString() || null
  // Read the whole form rather than naming each field: the supplier record now
  // has eighteen of them, and picking them off one at a time is how a field
  // silently stops being saved when it is added to the form.
  const parsed = supplierSchema.safeParse({
    ...Object.fromEntries(formData.entries()),
    isActive: formData.get('isActive') === 'on' || formData.get('isActive') === 'true',
    publishToStorefront: formData.get('publishToStorefront') === 'on'
      || formData.get('publishToStorefront') === 'true',
  })
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) }

  try {
    if (id) await updateSupplier(id, parsed.data, actor)
    else await createSupplier(parsed.data, actor)
    revalidatePath('/suppliers')
    return { ok: true, message: id ? 'Supplier updated.' : 'Supplier added.' }
  } catch (error) {
    return toState(error, 'Could not save the supplier.')
  }
}

export async function deleteSupplierAction(id: string): Promise<ActionState> {
  const actor = await requireCapability('supplier:manage')
  try {
    await deleteSupplier(id, actor)
    revalidatePath('/suppliers')
    return { ok: true, message: 'Supplier deleted.' }
  } catch (error) {
    return toState(error, 'Could not delete the supplier.')
  }
}

// --- Locations -------------------------------------------------------------

export async function saveLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireCapability('location:manage')
  const id = formData.get('id')?.toString() || null
  const active = formData.get('isOnHand') === 'on'
  const parsed = locationSchema.safeParse({
    name: formData.get('name'),
    type: formData.get('type'),
    addressLine: formData.get('addressLine'),
    city: formData.get('city'),
    country: formData.get('country'),
    notes: formData.get('notes'),
    /*
     * One switch, read once, and written to all of them.
     *
     * Alex: "can we make it simple and just have an active - inactive
     * toggle ... there is so many ticks for no reason what so ever. Either
     * they are in Dubai and on our website, trade portals, inventory main
     * view or they aren't."
     *
     * The form now asks once. The three columns stay, written together from
     * that one answer, so every query that reads them keeps working and the
     * finer grain is a code change away rather than a data migration — but
     * they can no longer drift apart, which is what put Hong Kong on the
     * website while it was off the trade list.
     *
     * An unticked checkbox is not in the payload at all, so `=== 'on'` is
     * the whole of the read and the absence is the false. Spelled out rather
     * than left to the schema's coercion, which would see undefined and
     * apply the default of true — turning every untick into a no-op. That is
     * not hypothetical: it is what this action did to `isOnHand` until an
     * hour ago, and to `publishToStorefront` for months before that.
     */
    isOnHand: active,
    publishToStorefront: active,
    showInTradeCatalogue: active,
    /*
     * And the fourth box, which is gone from the form.
     *
     * `isActive` was read nowhere in the application: its hint promised that
     * inactive locations could not receive new stock and nothing enforced
     * it. Kept in step with the real switch rather than left to rot at
     * whatever it happened to be, so a reader of the table is not told two
     * different stories about the same place.
     */
    isActive: active,
  })
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) }

  try {
    if (id) await updateLocation(id, parsed.data, actor)
    else await createLocation(parsed.data, actor)
    revalidatePath('/locations')
    revalidatePath('/inventory')
    return { ok: true, message: id ? 'Location updated.' : 'Location added.' }
  } catch (error) {
    return toState(error, 'Could not save the location.')
  }
}

export async function deleteLocationAction(id: string): Promise<ActionState> {
  const actor = await requireCapability('location:manage')
  try {
    await deleteLocation(id, actor)
    revalidatePath('/locations')
    return { ok: true, message: 'Location deleted.' }
  } catch (error) {
    return toState(error, 'Could not delete the location.')
  }
}

// --- Owners ----------------------------------------------------------------

export async function saveOwnerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireCapability('owner:manage')
  const id = formData.get('id')?.toString() || null
  const parsed = ownerSchema.safeParse({
    name: formData.get('name'),
    type: formData.get('type'),
    legalName: formData.get('legalName'),
    registrationNo: formData.get('registrationNo'),
    contactName: formData.get('contactName'),
    contactEmail: formData.get('contactEmail'),
    contactPhone: formData.get('contactPhone'),
    notes: formData.get('notes'),
    isActive: formData.get('isActive') === 'on' || formData.get('isActive') === 'true',
  })
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) }

  try {
    if (id) await updateOwner(id, parsed.data, actor)
    else await createOwner(parsed.data, actor)
    revalidatePath('/owners')
    revalidatePath('/inventory')
    return { ok: true, message: id ? 'Owner updated.' : 'Owner added.' }
  } catch (error) {
    return toState(error, 'Could not save the owner.')
  }
}

export async function deleteOwnerAction(id: string): Promise<ActionState> {
  const actor = await requireCapability('owner:manage')
  try {
    await deleteOwner(id, actor)
    revalidatePath('/owners')
    return { ok: true, message: 'Owner deleted.' }
  } catch (error) {
    return toState(error, 'Could not delete the owner.')
  }
}

// --- Inline creation from the watch form -----------------------------------

/**
 * Create a brand from within the add-watch form.
 *
 * Returns the new id so the calling form can select it immediately, rather
 * than sending the user to another page and losing what they had typed.
 * Matching an existing brand case-insensitively avoids "Rolex" and "rolex"
 * becoming two brands.
 */
export async function createBrandAction(name: string): Promise<ActionState & { id?: string; name?: string }> {
  const actor = await requireCapability('watch:create')
  const trimmed = name.trim()
  if (trimmed.length < 1) return { ok: false, message: 'Enter a brand name.' }
  if (trimmed.length > 80) return { ok: false, message: 'That brand name is too long.' }

  try {
    const { createOrFindBrand } = await import('@/server/services/reference-service')
    const brand = await createOrFindBrand(trimmed, actor)
    revalidatePath('/inventory/new')
    return { ok: true, id: brand.id, name: brand.name, message: brand.created ? `Added ${brand.name}.` : undefined }
  } catch (error) {
    return toState(error, 'Could not add that brand.')
  }
}

/** Create a supplier from within the add-watch form. */
export async function createSupplierInlineAction(name: string): Promise<ActionState & { id?: string; name?: string }> {
  const actor = await requireCapability('watch:create')
  const trimmed = name.trim()
  if (trimmed.length < 1) return { ok: false, message: 'Enter a supplier name.' }
  if (trimmed.length > 120) return { ok: false, message: 'That supplier name is too long.' }

  try {
    const { createOrFindSupplier, listSuppliers } = await import('@/server/services/reference-service')

    /*
     * Somebody typing the start of a supplier they already have.
     *
     * The register had "e" and "ed" in it beside "Edward Jackson": a picker
     * that creates whatever is typed turns a half-finished search into a new
     * supplier, and nobody notices until the list is full of initials. If
     * what was typed is the beginning of a name already on the register,
     * that is the one they were reaching for — say so rather than quietly
     * making a second.
     */
    /*
     * Only for the short ones, and with a way out.
     *
     * "Khunji" as a prefix of "Khunji Watches" is plausibly a second real
     * company; "ed" as a prefix of "Edward Jackson" is somebody who stopped
     * typing. Blocking every prefix would also dead-end a genuine two-letter
     * trading name, so this stops at four characters and points at the page
     * where such a name can still be added deliberately.
     */
    if (trimmed.length < 4) {
      const existing = await listSuppliers()
      const prefix = existing.find((supplier) =>
        supplier.name.toLowerCase() !== trimmed.toLowerCase()
        && supplier.name.toLowerCase().startsWith(trimmed.toLowerCase()))
      if (prefix) {
        return {
          ok: false,
          message: `Did you mean ${prefix.name}? If "${trimmed}" really is a separate supplier, add it on the Suppliers page.`,
        }
      }
    }

    const supplier = await createOrFindSupplier(trimmed, actor)
    revalidatePath('/inventory/new')
    revalidatePath('/suppliers')
    return { ok: true, id: supplier.id, name: supplier.name, message: supplier.created ? `Added ${supplier.name}.` : undefined }
  } catch (error) {
    return toState(error, 'Could not add that supplier.')
  }
}

/**
 * Add, rename, relink or deactivate somebody who sells.
 *
 * Behind `user:manage` rather than a capability of its own. The list decides
 * whose name goes on a sale and whose account sees its own figures, which is
 * the same kind of decision as who may sign in — and inventing a tenth
 * capability for a six-row table is how a permission model becomes
 * unreadable.
 */
export async function saveSalesPersonAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireCapability('user:manage')
  const id = formData.get('id')?.toString() || null

  try {
    const { saveSalesPerson } = await import('@/server/services/reference-service')
    // Typed as major units — nobody enters a retainer in fils — and as a
    // percentage, because "25" is what the agreement says and basis points
    // are an implementation detail of not losing a fils to rounding.
    const retainer = Math.round(Number((formData.get('retainer')?.toString() ?? '0').replace(/[^0-9.]/g, '') || '0') * 100)
    const rate = Number((formData.get('commissionPct')?.toString() ?? '0').replace(/[^0-9.]/g, '') || '0')
    if (!Number.isFinite(retainer) || retainer < 0) {
      return { ok: false, errors: { retainer: 'Enter a retainer, or zero.' } }
    }
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      return { ok: false, errors: { commissionPct: 'Enter a share between 0 and 100.' } }
    }

    await saveSalesPerson(id, {
      name: formData.get('name')?.toString() ?? '',
      userId: formData.get('userId')?.toString() || null,
      isActive: formData.get('isActive') === 'on' || formData.get('isActive') === 'true',
      retainer,
      commissionBps: Math.round(rate * 100),
    }, actor)
    revalidatePath('/sales-people')
    revalidatePath('/reports/people')
    revalidatePath('/inventory')
    revalidatePath('/sales')
    return { ok: true, message: id ? 'Saved.' : 'Added to the sales team.' }
  } catch (error) {
    return toState(error, 'Could not save that person.')
  }
}

export async function deleteSalesPersonAction(id: string): Promise<ActionState> {
  const actor = await requireCapability('user:manage')
  try {
    const { deleteSalesPerson } = await import('@/server/services/reference-service')
    await deleteSalesPerson(id, actor)
    revalidatePath('/sales-people')
    revalidatePath('/reports/people')
    return { ok: true, message: 'Removed.' }
  } catch (error) {
    return toState(error, 'Could not remove that person.')
  }
}

/**
 * Mark the suppliers that are really private individuals.
 *
 * Behind `supplier:update`, because that is what it is: a correction to
 * how a supplier is classified. Nothing is deleted and no stock moves.
 */
export async function markPrivateSellersAction(): Promise<{
  ok: boolean
  marked?: number
  error?: string
}> {
  const user = await requireCapability('supplier:manage')
  try {
    const { markPrivateSellers } = await import('@/server/services/trade-source')
    const { marked } = await markPrivateSellers(user)
    revalidatePath('/suppliers')
    revalidatePath('/inventory/new')
    return { ok: true, marked }
  } catch (error) {
    logger.error('marking private sellers failed', { error: (error as Error).message })
    return { ok: false, error: 'They could not be marked. Nothing was changed.' }
  }
}
