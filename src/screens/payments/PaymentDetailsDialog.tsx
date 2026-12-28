import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MoneyText } from '@/components/MoneyText'
import { formatDate } from '@/lib/dates'
import { paymentCategoryLabel } from '@/lib/constants'
import { moldOutstanding } from '@/lib/compute/profit'
import type { Mold, SyncedTransaction } from '@/lib/types'

export function PaymentDetailsDialog({
  transaction,
  location,
  molds,
  transactions,
  onClose,
  onEdit,
  onEditSplit,
  onDelete,
}: {
  transaction: SyncedTransaction | null
  location: string
  molds: Mold[]
  transactions: SyncedTransaction[]
  onClose: () => void
  onEdit: () => void
  onEditSplit: () => void
  onDelete: () => void
}) {
  if (!transaction) return null
  const time = transaction.dateTime ? new Date(transaction.dateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  const floor = transaction.moldId ? molds.find((mold) => mold.id === transaction.moldId) : undefined
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Payment details</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="rounded-xl border bg-muted/40 p-4">
            <p className="text-sm font-medium text-muted-foreground">{paymentCategoryLabel(transaction.subCategory)}</p>
            <MoneyText value={transaction.direction === 'credit' ? transaction.amount : -transaction.amount} signed kind={transaction.direction === 'credit' ? 'received' : 'paid'} className="mt-1 block text-2xl font-bold" />
            <p className="mt-1 text-sm text-muted-foreground">{formatDate(transaction.date)}{time ? ` · ${time}` : ''}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {transaction.settlementMode && <Badge variant="outline">{transaction.settlementMode}</Badge>}
            <Badge variant={transaction.status === 'provisional' ? 'warning' : 'secondary'}>{transaction.status ?? 'confirmed'}</Badge>
            {transaction.splitRole === 'child' && <Badge variant="outline">Split allocation</Badge>}
          </div>
          {location && <p className="text-sm">{location}</p>}
          {transaction.subCategory === 'OwnerReceipt' && floor && <p className="rounded-lg border bg-muted/30 p-3 text-xs">Current floor due: <MoneyText value={moldOutstanding(floor, transactions)} kind="outstanding" /></p>}
          {(transaction.financeCategory || transaction.financeSubcategory) && <p className="text-xs text-muted-foreground">Source category: {[transaction.financeCategory, transaction.financeSubcategory].filter(Boolean).join(' · ')}</p>}
          {transaction.payeeName && <p className="text-sm">Payee: {transaction.payeeName}</p>}
          {transaction.description && <p className="rounded-lg bg-muted/40 p-3 text-sm">{transaction.description}</p>}
        </div>
        <DialogFooter className="sm:justify-between">
          <Button type="button" variant="destructive" onClick={onDelete}>Delete</Button>
          <div className="flex gap-2"><Button type="button" variant="outline" onClick={onClose}>Close</Button>{transaction.splitRole === 'child' ? <Button type="button" onClick={onEditSplit}>Edit split</Button> : <Button type="button" onClick={onEdit} disabled={!!transaction.splitGroupId}>Edit</Button>}</div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
