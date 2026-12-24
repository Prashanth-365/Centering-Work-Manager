import { describe, expect, it } from 'vitest'
import { describeSyncError } from './syncError'

describe('sync error diagnostics', () => {
  it('preserves the Firestore code and raw message for permission denials', () => {
    const details = describeSyncError(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))
    expect(details.code).toBe('permission-denied')
    expect(details.message).toBe('Missing or insufficient permissions.')
    expect(details.userMessage).toContain('Firestore denied this request')
  })

  it('identifies unauthenticated, App Check, failed precondition, and bad file failures', () => {
    expect(describeSyncError(Object.assign(new Error('expired'), { code: 'unauthenticated' })).userMessage).toContain('sign-in')
    expect(describeSyncError(new Error('App Check token rejected')).userMessage).toContain('App Check')
    expect(describeSyncError(Object.assign(new Error('missing index'), { code: 'failed-precondition' })).userMessage).toContain('precondition')
    expect(describeSyncError(new Error('Could not read the file. If it is encrypted, enter the passphrase.')).userMessage).toContain('Could not read the file')
  })
})
