import * as React from 'react'
import { ArrowDownLeft, ArrowUpRight, Check } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { MoneyText } from '@/components/MoneyText'
import { formatDate } from '@/lib/dates'
import { paymentCategoryLabel } from '@/lib/constants'
import type { SyncedTransaction } from '@/lib/types'

export function PaymentRow({
  transaction,
  location,
  selected = false,
  onClick,
  onLongPress,
}: {
  transaction: SyncedTransaction
  location: string
  selected?: boolean
  onClick: () => void
  onLongPress?: () => void
}) {
  const isCredit = transaction.direction === 'credit'
  const timer = React.useRef<ReturnType<typeof setTimeout>>()
  const longPressed = React.useRef(false)
  function clearPress() {
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`flex w-full items-center gap-3 rounded-xl border bg-card px-3.5 py-3 text-left transition hover:border-primary/40 hover:bg-accent/30 ${selected ? 'border-primary bg-primary/5' : 'border-border'}`}
    >
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-full ${isCredit ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}>
        {selected ? <Check className="size-4" /> : isCredit ? <ArrowDownLeft className="size-4" /> : <ArrowUpRight className="size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold">{location || paymentCategoryLabel(transaction.subCategory)}</span>
          {transaction.splitRole === 'child' && <Badge variant="outline" className="shrink-0 text-[10px]">Split</Badge>}
        </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="shrink-0">{formatDate(transaction.date)}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{transaction.description || paymentCategoryLabel(transaction.subCategory)}</span>
        </span>
          {(transaction.financeCategory || transaction.financeSubcategory) && <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">Source: {[transaction.financeCategory, transaction.financeSubcategory].filter(Boolean).join(' · ')}</span>}
      </span>
      <MoneyText value={isCredit ? transaction.amount : -transaction.amount} signed kind={isCredit ? 'received' : 'paid'} className="shrink-0 text-sm font-bold tabular-nums" />
    </button>
  )
}
