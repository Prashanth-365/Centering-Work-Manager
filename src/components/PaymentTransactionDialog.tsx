import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatDate } from '@/lib/dates'
import { MoneyText } from '@/components/MoneyText'
import { paymentCategoryLabel } from '@/lib/constants'
import type { SyncedTransaction } from '@/lib/types'

export function PaymentTransactionDialog({
  transaction,
  location,
  onClose,
}: {
  transaction: SyncedTransaction | null
  location: string
  onClose: () => void
}) {
  if (!transaction) return null
  const time = transaction.dateTime ? new Date(transaction.dateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Payment details</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
            <div><p className="text-sm font-semibold">{paymentCategoryLabel(transaction.subCategory)}</p><p className="text-xs text-muted-foreground">{formatDate(transaction.date)}{time ? ` · ${time}` : ''}</p></div>
            <MoneyText value={transaction.direction === 'credit' ? transaction.amount : -transaction.amount} signed kind={transaction.direction === 'credit' ? 'received' : 'paid'} className="text-lg font-bold" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {transaction.settlementMode && <Badge variant="outline">{transaction.settlementMode}</Badge>}
            <Badge variant={transaction.status === 'provisional' ? 'warning' : 'secondary'}>{transaction.status ?? 'confirmed'}</Badge>
          </div>
          {location && <p className="text-sm">{location}</p>}
          {transaction.payeeName && <p className="text-sm">Payee: {transaction.payeeName}</p>}
          {transaction.description && <p className="rounded-lg bg-muted/40 p-3 text-sm">{transaction.description}</p>}
          <Button type="button" variant="outline" className="w-full" onClick={onClose}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
