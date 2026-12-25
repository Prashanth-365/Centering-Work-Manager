import { describe, expect, it } from 'vitest'
import { describeSyncError, withSyncStage } from './syncError'

describe('sync error diagnostics', () => {
  it('preserves the Firestore code and raw message for permission denials', () => {
    const details = describeSyncError(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied', syncStage: 'transactions.read-tombstones' }))
    expect(details.code).toBe('permission-denied')
    expect(details.stage).toBe('transactions.read-tombstones')
    expect(details.message).toBe('Missing or insufficient permissions.')
    expect(details.userMessage).toContain('Firestore denied this request')
  })

  it('attaches a stage without replacing the original Firestore error', async () => {
    const firestoreError = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })
    await expect(withSyncStage('transactions.write-import', async () => { throw firestoreError })).rejects.toBe(firestoreError)
    expect(describeSyncError(firestoreError).stage).toBe('transactions.write-import')
    expect(describeSyncError(firestoreError).code).toBe('permission-denied')
  })

  it('preserves the innermost stage when an error passes through outer stages', async () => {
    const firestoreError = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })
    await expect(withSyncStage('reconciliation.read-context', () =>
      withSyncStage('reconciliation.read-aliases', async () => { throw firestoreError }),
    )).rejects.toBe(firestoreError)
    expect(describeSyncError(firestoreError).stage).toBe('reconciliation.read-aliases')
  })

  it('identifies unauthenticated, App Check, failed precondition, and bad file failures', () => {
    expect(describeSyncError(Object.assign(new Error('expired'), { code: 'unauthenticated' })).userMessage).toContain('sign-in')
    expect(describeSyncError(new Error('App Check token rejected')).userMessage).toContain('App Check')
    expect(describeSyncError(Object.assign(new Error('missing index'), { code: 'failed-precondition' })).userMessage).toContain('precondition')
    expect(describeSyncError(new Error('Could not read the file. If it is encrypted, enter the passphrase.')).userMessage).toContain('Could not read the file')
  })
})
