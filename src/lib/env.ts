const env = import.meta.env as Record<string, string | undefined>

const read = (key: string) => (env[key] ?? '').trim()

export const firebaseConfig = {
  apiKey: read('VITE_FIREBASE_API_KEY'),
  authDomain: read('VITE_FIREBASE_AUTH_DOMAIN'),
  projectId: read('VITE_FIREBASE_PROJECT_ID'),
  appId: read('VITE_FIREBASE_APP_ID'),
}

export const RECAPTCHA_ENTERPRISE_SITE_KEY = read('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY')
