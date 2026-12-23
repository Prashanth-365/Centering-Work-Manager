import { money, moneySigned, moneyTone } from '@/lib/format'
import { cn } from '@/lib/utils'

export function MoneyText({
  value,
  signed,
  decimals,
  balance,
  className,
  muted,
}: {
  value: number
  signed?: boolean
  decimals?: boolean
  balance?: boolean
  className?: string
  muted?: boolean
}) {
  return (
    <span className={cn('tabular font-semibold', className, moneyTone(value), muted && value === 0 && 'text-muted-foreground')}>
      {signed || balance || (decimals && value < 0) ? moneySigned(value, decimals) : money(value, decimals)}
    </span>
  )
}
