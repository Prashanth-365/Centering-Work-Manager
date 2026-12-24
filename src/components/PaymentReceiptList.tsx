import * as React from 'react'
import { EmptyState } from '@/components/EmptyState'
import { Receipt } from 'lucide-react'
import { PaymentTransactionDialog } from '@/components/PaymentTransactionDialog'
import { MoneyText } from '@/components/MoneyText'
import { formatDate } from '@/lib/dates'
import type { SyncedTransaction } from '@/lib/types'

export function PaymentReceiptList({ transactions, locationFor, loaded = true }: {
  transactions: SyncedTransaction[]
  locationFor: (transaction: SyncedTransaction) => string
  loaded?: boolean
}) {
  const [selected, setSelected] = React.useState<SyncedTransaction | null>(null)
  const locationByTransaction = new Map(transactions.map((transaction) => [transaction.id, locationFor(transaction)]))
  const receipts = React.useMemo(() => transactions
    .filter((transaction) => transaction.subCategory === 'OwnerReceipt' && transaction.assignmentStatus === 'assigned' && (transaction.status == null || transaction.status === 'confirmed') && (transaction.direction === 'credit' || transaction.txnType === 'credit'))
    .sort((a, b) => b.date.localeCompare(a.date)), [transactions])

  return (
    <>
      {!loaded ? <p className="py-3 text-center text-sm text-muted-foreground">Loading owner receipts…</p> : receipts.length === 0 ? <EmptyState icon={Receipt} title="No owner receipts yet" /> : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {receipts.map((transaction) => (
            <button key={transaction.id} type="button" className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition active:bg-accent" onClick={() => setSelected(transaction)}>
              <div className="min-w-0"><p className="truncate text-sm font-medium">{transaction.description || locationByTransaction.get(transaction.id) || 'Owner receipt'}</p><p className="text-xs text-muted-foreground">{formatDate(transaction.date)}{locationByTransaction.get(transaction.id) ? ` · ${locationByTransaction.get(transaction.id)}` : ''}</p></div>
              <MoneyText value={transaction.amount} signed kind="received" className="shrink-0 text-sm" />
            </button>
          ))}
        </div>
      )}
      <PaymentTransactionDialog transaction={selected} location={selected ? locationByTransaction.get(selected.id) ?? '' : ''} onClose={() => setSelected(null)} />
    </>
  )
}
