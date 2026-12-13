const read = (value: string | undefined) => (value ?? '').trim()

export const firebaseConfig = {
  apiKey: read(import.meta.env.VITE_FIREBASE_API_KEY),
  authDomain: read(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
  projectId: read(import.meta.env.VITE_FIREBASE_PROJECT_ID),
  appId: read(import.meta.env.VITE_FIREBASE_APP_ID),
}

export const RECAPTCHA_ENTERPRISE_SITE_KEY = read(import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY)
