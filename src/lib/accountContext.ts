let activeAccountId: string | undefined
let activeUid: string | undefined

export function setActiveAccount(accountId: string | undefined, uid: string | undefined): void {
  activeAccountId = accountId
  activeUid = uid
}

export function getActiveAccountId(): string {
  if (!activeAccountId) throw new Error('No active account is selected.')
  return activeAccountId
}

export function getActiveUid(): string {
  if (!activeUid) throw new Error('No authenticated user is active.')
  return activeUid
}
