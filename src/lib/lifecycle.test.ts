import { describe, expect, it } from 'vitest'
import { buildingDatesFromMolds, buildingStatusFromMolds, moldStatusFromDates, moldStatusWithPayment, validateMoldDates } from './lifecycle'

describe('lifecycle date derivation', () => {
  it.each([
    [undefined, undefined, undefined, false, 'Not Started'],
    ['2026-02-01', undefined, undefined, false, 'In Progress'],
    ['2026-02-01', '2026-03-01', undefined, false, 'Completed'],
    ['2026-02-01', '2026-03-01', '2026-04-01', false, 'Material Removed'],
    [undefined, undefined, undefined, true, 'In Progress'],
  ] as const)('derives work status from dates/attendance', (start, cast, removal, attendance, expected) => {
    expect(moldStatusFromDates(start, cast, removal, attendance)).toBe(expected)
  })

  it('marks a paid floor Cleared and reverts when no longer paid', () => {
    const dates = { startDate: '2026-02-01', completedDate: '2026-03-01' }
    expect(moldStatusWithPayment(dates, false, 'Paid')).toBe('Cleared')
    expect(moldStatusWithPayment(dates, false, 'Partly Paid')).toBe('Completed')
  })

  it.each([
    [{ completedDate: '2026-02-01' }, 'Add a start date before setting a cast date.'],
    [{ startDate: '2026-03-01', completedDate: '2026-02-01' }, 'Start date must be on or before cast date.'],
    [{ startDate: '2026-01-01', completedDate: '2026-03-01', removedDate: '2026-02-01' }, 'Cast date must be on or before removal date.'],
    [{ startDate: '2026-01-01', completedDate: '2026-02-01', removedDate: '2026-03-01' }, undefined],
  ] as const)('validates milestone order', (dates, message) => {
    expect(validateMoldDates(dates)).toBe(message)
  })

  it('uses earliest start, preserves overrides, and has no derived end date before clearance', () => {
    const molds = [{ startDate: '2026-04-01', removedDate: '2026-05-01' }, { startDate: '2026-03-01' }, {}]
    expect(buildingDatesFromMolds(molds)).toEqual({ startDate: '2026-03-01', endDate: undefined })
    expect(buildingDatesFromMolds(molds, { startDateOverride: '2026-01-01', endDateOverride: '2026-06-01' }, '2026-05-01')).toEqual({ startDate: '2026-01-01', endDate: '2026-06-01' })
  })

  it('rolls buildings to On Hold only when every floor is cast or removed; full payment clears the building', () => {
    expect(buildingStatusFromMolds([{ workStatus: 'Completed', paymentStatus: 'Billed' }, { workStatus: 'Material Removed', paymentStatus: 'Billed' }])).toBe('On Hold')
    expect(buildingStatusFromMolds([{ workStatus: 'Completed', paymentStatus: 'Billed' }, { workStatus: 'In Progress', paymentStatus: 'Billed' }])).toBe('In Progress')
    expect(buildingStatusFromMolds([{ workStatus: 'Completed', paymentStatus: 'Billed' }], 'Completed')).toBe('Completed')
    expect(buildingStatusFromMolds([{ workStatus: 'Cleared', paymentStatus: 'Paid', billAmount: 100 }], 'On Hold')).toBe('On Hold')
    expect(buildingStatusFromMolds([{ workStatus: 'Cleared', paymentStatus: 'Paid', billAmount: 100 }], 'Completed')).toBe('Cleared')
  })
})
