'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Trash2 } from 'lucide-react'
import { Button, Modal, useToast } from '@/components/ui'
import { deletePurchaseAction } from '@/app/actions/purchases'

/**
 * Striking a purchase off, behind a question.
 *
 * Confirmed rather than instant, and the confirmation says what else
 * goes: the watch comes off the book with it, because the two are one
 * event and a purchase deleted out from under a watch leaves stock the
 * business cannot prove it owns.
 *
 * Rendered only where the reader holds `purchase:delete`, which is the
 * owner alone — but the server asserts that again, because a button that
 * is not drawn is not a permission check.
 */
export function DeletePurchase({ id, invoiceNo, stockNo }: {
  id: string
  invoiceNo: string
  stockNo: number
}) {
  const router = useRouter()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [working, setWorking] = useState(false)

  async function remove() {
    setWorking(true)
    try {
      const state = await deletePurchaseAction(id)
      if (!state.ok) {
        toast.error('That was not removed', state.message)
        return
      }
      toast.success('Removed', state.message)
      setAsking(false)
      router.push('/purchases')
      router.refresh()
    } finally {
      setWorking(false)
    }
  }

  return (
    <>
      <Button variant="ghost" onClick={() => setAsking(true)}>
        <Trash2 className="size-4" aria-hidden />
        Delete
      </Button>

      <Modal
        open={asking}
        onClose={() => setAsking(false)}
        title={`Delete invoice ${invoiceNo}?`}
        description={
          `Stock ${stockNo} comes off the book with it. The record is kept, marked as `
          + 'removed and showing who removed it, because the seller has a copy of this invoice.'
        }
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAsking(false)} disabled={working}>
              Keep it
            </Button>
            <Button variant="danger" onClick={remove} loading={working}>
              Delete it
            </Button>
          </>
        )}
      >
        <p className="text-small text-content-secondary">
          If this watch has already been sold, void the sale first — this will
          refuse rather than leave a sale with nothing behind it.
        </p>
      </Modal>
    </>
  )
}
