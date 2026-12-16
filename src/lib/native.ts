// Thin Capacitor wrappers. All are safe to call on the web (they no-op or use a
// web fallback), so screens can call them unconditionally.
import { App } from '@capacitor/app'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning'
import { extractVpaFromUpiUri } from './settlement'

interface UpiIntentPlugin {
  launch(options: { url: string }): Promise<{ response?: string; status?: string; txnId?: string; approvalRefNo?: string; txnRef?: string; activityResultCode?: number }>
}

const UpiIntent = registerPlugin<UpiIntentPlugin>('UpiIntent')

export function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

export function isAndroid(): boolean {
  return Capacitor.getPlatform() === 'android'
}

export async function launchUpiPayment(url: string) {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') throw new Error('UPI app launch is available only in the Android app.')
  return UpiIntent.launch({ url })
}

export async function scanPayeeVpa(): Promise<string> {
  if (!Capacitor.isNativePlatform()) throw new Error('QR scanning is available in the Android app.')
  const permissions = await BarcodeScanner.requestPermissions()
  if (permissions.camera !== 'granted' && permissions.camera !== 'limited') {
    throw new Error('Camera permission is needed to scan a payment QR. You can enter the VPA manually instead.')
  }
  const result = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] })
  for (const barcode of result.barcodes) {
    const vpa = extractVpaFromUpiUri(barcode.rawValue || barcode.displayValue)
    if (vpa) return vpa
  }
  throw new Error('No valid UPI payee VPA was found in the scanned QR.')
}

/** Register a hardware back-button handler (Android). No-op on web. Returns cleanup. */
export function onBackButton(handler: () => void): () => void {
  if (!isNative()) return () => {}
  const sub = App.addListener('backButton', handler)
  return () => {
    void sub.then((h) => h.remove())
  }
}

/** Notify when the native app moves to background/foreground (used for re-lock).
 * Web callers should use `visibilitychange` instead — this no-ops off-native. */
export function onAppStateChange(handler: (active: boolean) => void): () => void {
  if (!isNative()) return () => {}
  const sub = App.addListener('appStateChange', ({ isActive }) => handler(isActive))
  return () => {
    void sub.then((h) => h.remove())
  }
}

export function exitApp(): void {
  if (isNative()) void App.exitApp()
}

// --- Screen orientation (best-effort) --------------------------------------
// The Weekly summary is a wide table that reads best in landscape. We use the
// web Screen Orientation API (available inside the Android WebView) to nudge the
// device into landscape for the full-screen view, falling back silently when the
// platform doesn't allow programmatic locking. The responsive layout still works
// if the user rotates manually, so a failed lock is non-fatal.
type OrientationLock = (orientation: 'landscape' | 'portrait' | 'any') => Promise<void>

function orientationApi(): (ScreenOrientation & { lock?: OrientationLock }) | undefined {
  if (typeof screen === 'undefined') return undefined
  return screen.orientation as (ScreenOrientation & { lock?: OrientationLock }) | undefined
}

/** Try to lock the screen to landscape. Returns true if the lock was accepted. */
export async function lockLandscape(): Promise<boolean> {
  const o = orientationApi()
  if (!o?.lock) return false
  try {
    await o.lock('landscape')
    return true
  } catch {
    return false
  }
}

/** Release any orientation lock so the app returns to its default. No-op if unsupported. */
export function unlockOrientation(): void {
  const o = orientationApi()
  try {
    o?.unlock?.()
  } catch {
    /* ignore — some platforms reject unlock when no lock is held */
  }
}
