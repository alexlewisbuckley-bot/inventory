'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle2, Link2Off, Loader2, Sheet } from 'lucide-react'
import {
  Button, Card, CardBody, CardHeader, TextField, TextareaField, useToast,
} from '@/components/ui'
import { forgetSheetAction, saveSheetAction, testSheetAction } from '@/app/actions/sheet'
import type { SheetStatus } from '@/server/services/google-sheets'

/**
 * Connecting purchases to a Google Sheet.
 *
 * The setup is four steps in somebody else's product and one paste here,
 * so the screen says the four steps rather than assuming they are known.
 * The step people miss is the third — sharing the sheet with the service
 * account, which has no obvious reason to be necessary until it fails —
 * so it is called out, and the Check button writes a real row rather than
 * validating the key, because only a real write catches it.
 */
export function SheetPanel({ status }: { status: SheetStatus }) {
  const router = useRouter()
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)

  async function save(form: FormData) {
    setSaving(true)
    try {
      const result = await saveSheetAction(form)
      if (!result.ok) {
        toast.error('Not connected', result.message)
        return
      }
      toast.success('Saved', 'Now press Check to prove it can write.')
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  async function check() {
    setChecking(true)
    try {
      const result = await testSheetAction()
      if (result.ok) toast.success('It works', result.message)
      else toast.error('It could not write', result.message)
    } finally {
      setChecking(false)
    }
  }

  async function forget() {
    await forgetSheetAction()
    toast.success('Disconnected', 'Purchases will stop being copied to the sheet.')
    router.refresh()
  }

  return (
    <Card>
      <CardHeader
        title="Purchases → Google Sheet"
        description="Every purchase recorded is appended as a row, as it is saved."
      />
      <CardBody>
        {status.configured ? (
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-md border border-line-subtle bg-surface-subtle p-3">
            <CheckCircle2 className="size-4 text-content-accent" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-small font-semibold text-content-primary">Connected</p>
              <p className="truncate text-caption text-content-secondary">
                {status.clientEmail} → sheet {status.spreadsheetId}
              </p>
            </div>
            <Button variant="secondary" onClick={check} disabled={checking}>
              {checking ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sheet className="size-4" aria-hidden />}
              Check
            </Button>
            <Button variant="ghost" onClick={forget}>
              <Link2Off className="size-4" aria-hidden />
              Disconnect
            </Button>
          </div>
        ) : (
          <ol className="mb-5 flex list-decimal flex-col gap-1.5 pl-5 text-caption text-content-secondary">
            <li>In Google Cloud, make a service account and enable the Google Sheets API.</li>
            <li>Create a JSON key for it and download the file.</li>
            <li>
              <span className="font-semibold text-content-primary">
                Share your sheet with the service account’s email address, as an Editor.
              </span>{' '}
              This is the step everybody misses, and nothing works without it.
            </li>
            <li>Add a tab called <code>Purchases</code>, then paste the three things below.</li>
          </ol>
        )}

        <form action={save} className="flex flex-col gap-4">
          <TextField
            name="spreadsheetId"
            label="Sheet link or id"
            defaultValue={status.spreadsheetId ?? ''}
            placeholder="https://docs.google.com/spreadsheets/d/…"
            hint="Paste the whole link; the id is taken out of it."
          />
          <TextField
            name="clientEmail"
            label="Service account email"
            defaultValue={status.clientEmail ?? ''}
            placeholder="something@your-project.iam.gserviceaccount.com"
            hint="The “client_email” in the JSON file. This is what the sheet must be shared with."
          />
          <TextareaField
            name="privateKey"
            label="Private key"
            rows={4}
            placeholder={'-----BEGIN PRIVATE KEY-----\n…'}
            hint="The “private_key” from the same file, including the BEGIN and END lines. Stored sealed, and never shown again."
          />
          <div>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sheet className="size-4" aria-hidden />}
              {status.configured ? 'Replace the connection' : 'Connect'}
            </Button>
          </div>
        </form>

        {/*
          Said here, where somebody is deciding to turn it on.

          A sheet is one link away from everyone it has ever been shared
          with, and this one is about to fill up with the names of people
          who sold watches. What it does not contain is the part worth
          stating out loud.
        */}
        <p className="mt-5 border-t border-line-subtle pt-4 text-caption text-content-secondary">
          The row carries the invoice, the date, the seller’s name and contact
          details, the watch and what was paid. It deliberately does{' '}
          <span className="font-semibold text-content-primary">not</span> carry the
          Emirates ID number or the home address — those stay in the system, behind
          a login and an audit trail.
        </p>
      </CardBody>
    </Card>
  )
}
