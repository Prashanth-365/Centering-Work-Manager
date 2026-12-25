export interface SyncErrorDetails {
  code?: string
  stage?: string
  message: string
  userMessage: string
}

export function describeSyncError(error: unknown): SyncErrorDetails {
  const candidate = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown; syncStage?: unknown } : undefined
  const code = typeof candidate?.code === 'string' ? candidate.code : undefined
  const stage = typeof candidate?.syncStage === 'string' ? candidate.syncStage : undefined
  const message = error instanceof Error ? error.message : typeof candidate?.message === 'string' ? candidate.message : 'Sync failed. Try again.'
  const normalized = message.toLowerCase()
  const appCheckFailure = /app\s?check|attestation|debug token|appcheck/.test(normalized)
  let userMessage = message

  if (appCheckFailure) userMessage = 'Firebase App Check rejected this request. Check the App Check provider and registered debug token for this build.'
  else if (code === 'unauthenticated' || code === 'auth/user-token-expired') userMessage = 'Your sign-in is missing or expired. Sign in again before syncing.'
  else if (code === 'permission-denied') userMessage = 'Firestore denied this request. Verify this signed-in account has active administrator membership and that the account is available; the diagnostic below contains the raw Firestore error.'
  else if (code === 'failed-precondition') userMessage = 'Firestore could not complete this request because a required precondition is not met. Check the diagnostic below for the exact cause.'
  else if (message.includes('Could not read the selected backup file')) userMessage = message
  else if (!code && /could not read the file|encrypted|passphrase|json|backup file/i.test(message)) userMessage = message

  return { code, stage, message, userMessage }
}

export async function withSyncStage<T>(stage: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error && typeof error === 'object') {
      if (!('syncStage' in error)) Object.assign(error, { syncStage: stage })
      throw error
    }
    const wrapped = new Error(String(error)) as Error & { syncStage: string }
    wrapped.syncStage = stage
    throw wrapped
  }
}
