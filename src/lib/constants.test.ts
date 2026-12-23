import { describe, expect, it } from 'vitest'
import { autoMatchSubCategory, paymentCategoryLabel } from './constants'
import { moneyTone } from './format'

describe('payment category labels and Finance aliases', () => {
  it.each([
    ['Worker payment', 'Wage'],
    ['Worker payments', 'Wage'],
    ['Wage', 'Wage'],
    ['Salary', 'Wage'],
    ['Owner payment', 'OwnerReceipt'],
    ['Owner receipts', 'OwnerReceipt'],
    ['Advance', 'Advance'],
    ['Food', 'Food'],
    ['Transport', 'Transport'],
    ['Rent', 'Rent'],
  ] as const)('maps %s to stored key %s', (name, key) => {
    expect(autoMatchSubCategory(name)).toBe(key)
  })

  it('changes display labels without changing stored keys', () => {
    expect(paymentCategoryLabel('Wage')).toBe('Worker payment')
    expect(paymentCategoryLabel('OwnerReceipt')).toBe('Owner payment')
    expect(paymentCategoryLabel('Advance')).toBe('Advance')
  })
})

describe('money tone', () => {
  it('uses sign, not debt or payment direction', () => {
    expect(moneyTone(10)).toBe('text-success')
    expect(moneyTone(-10)).toBe('text-destructive')
    expect(moneyTone(0)).toBe('text-foreground')
  })
})
