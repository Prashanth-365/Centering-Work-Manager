import * as React from 'react'
import { getIdTokenResult, onAuthStateChanged, GoogleAuthProvider, RecaptchaVerifier, signInWithPopup, signInWithRedirect, getRedirectResult, signInWithPhoneNumber, signInWithCustomToken, signOut, type ConfirmationResult, type User } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { FirebaseAuthentication } from '@capacitor-firebase/authentication'
import { SplashScreen } from '@capacitor/splash-screen'
import { auth, firebaseConfigured, firestore, functions } from '@/lib/firebase'
import { setActiveAccount } from '@/lib/accountContext'
import { isNative } from '@/lib/native'
import { StartupSplash } from '@/components/StartupSplash'
import type { AccountMember } from '@/lib/types'

interface AuthState {
  accountId: string
  uid: string
  member: AccountMember
}

const AuthContext = React.createContext<AuthState | undefined>(undefined)

export function useAccount() {
  const value = React.useContext(AuthContext)
  if (!value) throw new Error('Account context is unavailable.')
  return value
}

function Loading({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-dvh items-center justify-center bg-background p-6">{children}</main>
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const [user, setUser] = React.useState<User | null>(null)
  const [authResolved, setAuthResolved] = React.useState(!auth)
  const [account, setAccount] = React.useState<AuthState>()
  const [accountResolved, setAccountResolved] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [phone, setPhone] = React.useState('')
  const [otp, setOtp] = React.useState('')
  const [confirmation, setConfirmation] = React.useState<ConfirmationResult>()
  const [nativeVerificationId, setNativeVerificationId] = React.useState('')
  const [nativeCodeSent, setNativeCodeSent] = React.useState(false)
  const [nativeListeners, setNativeListeners] = React.useState<Array<{ remove: () => Promise<void> }>>([])
  const [nativeAuthResolved, setNativeAuthResolved] = React.useState(!isNative())
  const [splashHidden, setSplashHidden] = React.useState(false)
  const [splashStartedAt] = React.useState(() => Date.now())
  const recaptcha = React.useRef<RecaptchaVerifier>()
  const nativeExchange = React.useRef<Promise<void> | null>(null)
  const nativePlatform = isNative()

  const exchangeNativeSession = React.useCallback(async () => {
    if (!auth || !functions) throw new Error('Firebase is not configured.')
    if (!nativeExchange.current) {
      nativeExchange.current = (async () => {
        const { token: identityToken } = await FirebaseAuthentication.getIdToken({ forceRefresh: true })
        const exchange = httpsCallable<{ identityToken: string }, { token: string }>(functions, 'exchangeNativeAuthToken')
        const result = await exchange({ identityToken })
        await signInWithCustomToken(auth, result.data.token)
      })().finally(() => { nativeExchange.current = null })
    }
    await nativeExchange.current
  }, [])

  React.useEffect(() => {
    if (!auth || !nativePlatform) return
    let active = true
    let listener: { remove: () => Promise<void> } | undefined
    void (async () => {
      try {
        const handle = await FirebaseAuthentication.addListener('authStateChange', async ({ user: nativeUser }) => {
          if (!active || !nativeUser) return
          setNativeAuthResolved(false)
          try {
            await exchangeNativeSession()
            if (active) setNativeAuthResolved(true)
          } catch (error) {
            if (active) {
              setError((error as Error).message)
              setNativeAuthResolved(true)
            }
          }
        })
        listener = handle
        const current = await FirebaseAuthentication.getCurrentUser()
        if (active && current.user) {
          await exchangeNativeSession()
          if (active) setNativeAuthResolved(true)
        } else if (active && !nativeExchange.current) {
          setNativeAuthResolved(true)
        }
      } catch (error) {
        if (active) {
          setError((error as Error).message)
          setNativeAuthResolved(true)
        }
      }
    })()
    return () => { active = false; void listener?.remove() }
  }, [exchangeNativeSession, nativePlatform])

  React.useEffect(() => {
    if (!auth) return
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser)
      setAccount(undefined)
      setAccountResolved(false)
      setAuthResolved(true)
    })
  }, [])

  const resolvePhoneAccount = React.useCallback(async (signedInUser: User): Promise<AuthState> => {
    if (!functions || !firestore) throw new Error('Firebase is not configured.')
    const resolve = httpsCallable<void, { accountId: string; role: AccountMember['role'] }>(functions, 'resolvePhoneMembership')
    const result = await resolve()
    const memberSnap = await getDoc(doc(firestore, 'accountMembers', `${result.data.accountId}_${signedInUser.uid}`))
    if (!memberSnap.exists() || !memberSnap.data().active || memberSnap.data().role !== result.data.role) {
      throw new Error('Phone account membership could not be verified.')
    }
    const member = memberSnap.data() as AccountMember
    return { accountId: result.data.accountId, uid: signedInUser.uid, member }
  }, [])

  React.useEffect(() => {
    if (!auth || !firestore) {
      setAccount(undefined)
      setAccountResolved(true)
      setActiveAccount(undefined, undefined)
      return
    }
    if (!user) {
      setAccount(undefined)
      setAccountResolved(false)
      setActiveAccount(undefined, undefined)
      return
    }
    let cancelled = false
    setAccount(undefined)
    setAccountResolved(false)
    setActiveAccount(undefined, undefined)
    setError('')
    void (async () => {
      try {
        const token = await getIdTokenResult(user)
        const signInProvider = (token.claims.nativeAuthProvider as string | undefined)
          ?? (token.claims.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider
        if (signInProvider === 'phone') {
          const resolved = await resolvePhoneAccount(user)
          if (cancelled) return
          setActiveAccount(resolved.accountId, resolved.uid)
          setAccount(resolved)
          setAccountResolved(true)
          return
        }
        if (signInProvider !== 'google.com') throw new Error('Use Google for admin access or an assigned phone number for team access.')
        const indexRef = doc(firestore, 'adminAccountIndex', user.uid)
        const indexSnap = await getDoc(indexRef)
        let accountId = indexSnap.exists() ? String(indexSnap.data().accountId) : ''
        if (!accountId) {
          if (!functions) throw new Error('Firebase Functions is unavailable.')
          const provision = httpsCallable<{ displayName: string }, { accountId: string }>(functions, 'provisionAdminAccount')
          const result = await provision({ displayName: user.displayName || user.email || 'My account' })
          accountId = result.data.accountId
        }
        const memberSnap = await getDoc(doc(firestore, 'accountMembers', `${accountId}_${user.uid}`))
        if (!memberSnap.exists() || !memberSnap.data().active || memberSnap.data().role !== 'admin') {
          throw new Error('This Google account does not have active admin access.')
        }
        if (cancelled) return
        const member = memberSnap.data() as AccountMember
        setActiveAccount(accountId, user.uid)
        setAccount({ accountId, uid: user.uid, member })
        setAccountResolved(true)
      } catch (e) {
        if (!cancelled) {
          setError((e as Error).message)
          setAccountResolved(true)
        }
      }
    })()
    return () => { cancelled = true }
  }, [user, resolvePhoneAccount])

  React.useEffect(() => () => recaptcha.current?.clear(), [])

  React.useEffect(() => {
    if (nativePlatform || !auth) return
    void getRedirectResult(auth).catch((e) => setError((e as Error).message))
  }, [])

  const signedIn = authResolved && nativeAuthResolved && !!user
  const resolvedState = !authResolved || !nativeAuthResolved || (signedIn && !accountResolved)
  const shouldShowSplash = resolvedState || (!!user && accountResolved && !!account && !splashHidden)
  const authStateKnown = authResolved && nativeAuthResolved && (!user || accountResolved)
  const splashMessage = !authResolved || !nativeAuthResolved
    ? 'Checking sign-in…'
    : user && !accountResolved
      ? 'Loading your account…'
      : account && !splashHidden
        ? 'Preparing your workspace…'
        : 'Checking sign-in…'

  React.useEffect(() => {
    if (!nativePlatform || !authStateKnown) return
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => { void SplashScreen.hide().catch(() => undefined) })
    })
    return () => { window.cancelAnimationFrame(firstFrame); window.cancelAnimationFrame(secondFrame) }
  }, [nativePlatform, authStateKnown])

  React.useEffect(() => {
    if (!account || splashHidden) return
    const timer = window.setTimeout(() => setSplashHidden(true), Math.max(0, 350 - (Date.now() - splashStartedAt)))
    return () => window.clearTimeout(timer)
  }, [account, splashHidden, splashStartedAt])

  React.useEffect(() => {
    if (!nativePlatform || !user || !nativeCodeSent) return
    setNativeCodeSent(false)
    setNativeVerificationId('')
    nativeListeners.forEach((listener) => void listener.remove())
    setNativeListeners([])
  }, [nativeCodeSent, nativeListeners, nativePlatform, user])

  const logout = async () => {
    if (nativePlatform) await FirebaseAuthentication.signOut()
    if (auth) await signOut(auth)
  }

  if (!firebaseConfigured || !auth || !firestore || !functions) {
    return <div className="flex min-h-dvh items-center justify-center bg-background p-6 text-center"><div><h1 className="text-xl font-semibold">Firebase is not configured</h1><p className="mt-2 text-sm text-muted-foreground">Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID.</p></div></div>
  }
  if (shouldShowSplash) return <StartupSplash status={splashMessage} />
  if (!user) {
    const firebaseAuth = auth
    if (!firebaseAuth) return <Loading>Firebase Authentication is unavailable.</Loading>
    const login = async () => {
      setBusy(true); setError('')
      try {
        if (nativePlatform) await FirebaseAuthentication.signInWithGoogle()
        else await signInWithPopup(firebaseAuth, new GoogleAuthProvider())
      }
      catch (e) {
        const code = (e as { code?: string }).code
        if (!nativePlatform && (code === 'auth/popup-blocked' || code === 'auth/popup-closed-by-user')) await signInWithRedirect(firebaseAuth, new GoogleAuthProvider())
        else setError((e as Error).message)
      } finally { setBusy(false) }
    }
    const sendOtp = async () => {
      setBusy(true); setError('')
      try {
        if (nativePlatform) {
          const codeSent = await FirebaseAuthentication.addListener('phoneCodeSent', ({ verificationId }) => {
            setNativeVerificationId(verificationId)
            setNativeCodeSent(true)
            setBusy(false)
          })
          const failed = await FirebaseAuthentication.addListener('phoneVerificationFailed', ({ message }) => {
            setError(message)
            setBusy(false)
          })
          await FirebaseAuthentication.signInWithPhoneNumber({ phoneNumber: phone.trim() })
          setNativeListeners([codeSent, failed])
        } else {
          if (!recaptcha.current) recaptcha.current = new RecaptchaVerifier(firebaseAuth, 'phone-recaptcha', { size: 'invisible' })
          setConfirmation(await signInWithPhoneNumber(firebaseAuth, phone.trim(), recaptcha.current))
        }
      } catch (e) {
        recaptcha.current?.clear()
        recaptcha.current = undefined
        setError((e as Error).message)
      } finally { setBusy(false) }
    }
    const verifyOtp = async () => {
      if (nativePlatform) {
        if (!nativeVerificationId) return
        setBusy(true); setError('')
        try {
          await FirebaseAuthentication.confirmVerificationCode({ verificationId: nativeVerificationId, verificationCode: otp.trim() })
          setNativeCodeSent(false)
          setNativeVerificationId('')
          nativeListeners.forEach((listener) => void listener.remove())
          setNativeListeners([])
        } catch (e) { setError((e as Error).message) }
        finally { setBusy(false) }
        return
      }
      if (!confirmation) return
      setBusy(true); setError('')
      try { await confirmation.confirm(otp.trim()) }
      catch (e) { setError((e as Error).message) }
      finally { setBusy(false) }
    }
    const codeSent = Boolean(confirmation) || nativeCodeSent
    return <Loading><div className="w-full max-w-sm"><h1 className="text-2xl font-bold">Centering Manager</h1><p className="mt-2 text-muted-foreground">Admins sign in with Google. Team members sign in with their assigned phone number.</p><button disabled={busy} onClick={() => void login()} className="mt-6 w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground">{busy ? 'Signing in…' : 'Continue with Google (admin)'}</button><div className="my-5 border-t border-border" /><label className="block text-left text-sm font-medium" htmlFor="login-phone">Phone number</label><input id="login-phone" type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+919876543210" className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2" />{codeSent && <><label className="mt-3 block text-left text-sm font-medium" htmlFor="login-otp">Verification code</label><input id="login-otp" inputMode="numeric" autoComplete="one-time-code" value={otp} onChange={(event) => setOtp(event.target.value)} className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2" /></>}<button disabled={busy || (codeSent ? otp.trim().length < 6 : phone.trim().length < 8)} onClick={() => void (codeSent ? verifyOtp() : sendOtp())} className="mt-3 w-full rounded-xl border border-border px-4 py-3 font-semibold">{busy ? 'Please wait…' : codeSent ? 'Verify code' : 'Send phone code'}</button><div id="phone-recaptcha" />{error && <p className="mt-3 text-sm text-destructive">{error}</p>}</div></Loading>
  }
  if (!account) return <Loading>{error ? <div><p className="text-destructive">{error}</p><button className="mt-3 underline" onClick={() => void logout()}>Sign out</button></div> : 'Loading account…'}</Loading>
  return <AuthContext.Provider value={account}>{children}</AuthContext.Provider>
}
