import type { Metadata } from 'next'
import { requireCapability } from '@/server/auth/session'
import { sheetStatus } from '@/server/services/google-sheets'
import { SheetPanel } from '@/components/settings/SheetPanel'

export const metadata: Metadata = { title: 'Google Sheet' }
export const dynamic = 'force-dynamic'

export default async function SheetSettingsPage() {
  await requireCapability('settings:manage')
  return <SheetPanel status={await sheetStatus()} />
}
