import { money, moneySigned, moneyTone, type MoneyKind } from '@/lib/format'
import { cn } from '@/lib/utils'

export function MoneyText({
  value,
  signed,
  decimals,
  balance,
  className,
  muted,
  kind = 'neutral',
}: {
  value: number
  signed?: boolean
  decimals?: boolean
  balance?: boolean
  className?: string
  muted?: boolean
  kind?: MoneyKind
}) {
  return (
    <span className={cn('tabular font-semibold', className, moneyTone(value, kind), muted && value === 0 && 'text-muted-foreground')}>
      {signed || balance || (decimals && value < 0) ? moneySigned(value, decimals) : money(value, decimals)}
    </span>
  )
}
