import { initializeApp, getApps } from 'firebase/app'
import { CustomProvider, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check'
import { getAuth } from 'firebase/auth'
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  connectFirestoreEmulator,
} from 'firebase/firestore'
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions'
import { Capacitor } from '@capacitor/core'
import { FirebaseAppCheck } from '@capacitor-firebase/app-check'
import { firebaseConfig, RECAPTCHA_ENTERPRISE_SITE_KEY } from './env'

export const firebaseConfigured = Object.values(firebaseConfig).every(Boolean)

const app = firebaseConfigured
  ? getApps()[0] ?? initializeApp(firebaseConfig)
  : undefined

export const auth = app ? getAuth(app) : undefined
export const firestore = app
  ? initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    })
  : undefined
export const functions = app ? getFunctions(app, 'asia-south1') : undefined

if (app && import.meta.env.DEV) {
  ;(self as typeof self & { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = true
}

if (app && import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true') {
  connectFirestoreEmulator(firestore!, '127.0.0.1', 8080)
  connectFunctionsEmulator(functions!, '127.0.0.1', 5001)
}

if (app && Capacitor.isNativePlatform()) {
  const nativeAppCheckDebug = import.meta.env.DEV
  const appCheckInitialized = FirebaseAppCheck.initialize({
    debug: nativeAppCheckDebug,
    isTokenAutoRefreshEnabled: true,
  })
  initializeAppCheck(app, {
    provider: new CustomProvider({
      getToken: async () => {
        await appCheckInitialized
        const result = await FirebaseAppCheck.getToken({ forceRefresh: false })
        return { token: result.token, expireTimeMillis: result.expireTimeMillis ?? Date.now() + 60 * 60 * 1000 }
      },
    }),
    isTokenAutoRefreshEnabled: true,
  })
} else if (app && import.meta.env.PROD) {
  if (!RECAPTCHA_ENTERPRISE_SITE_KEY) throw new Error('Production App Check site key is not configured.')
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_ENTERPRISE_SITE_KEY), isTokenAutoRefreshEnabled: true })
}
