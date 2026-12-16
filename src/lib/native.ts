// Thin Capacitor wrappers. All are safe to call on the web (they no-op or use a
// web fallback), so screens can call them unconditionally.
import { App } from '@capacitor/app'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Clipboard } from '@capacitor/clipboard'
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning'
import { extractVpaFromUpiUri } from './settlement'

export interface InstalledUpiApp {
  packageName: string
  name: string
}

export class CameraPermissionDeniedError extends Error {
  constructor() {
    super('Camera permission was denied. Enable Camera for this app in system settings, or enter the UPI ID manually.')
    this.name = 'CameraPermissionDeniedError'
  }
}

interface UpiIntentPlugin {
  launch(options: { url: string }): Promise<{ response?: string; status?: string; txnId?: string; approvalRefNo?: string; txnRef?: string; activityResultCode?: number }>
  getInstalledUpiApps(): Promise<{ apps: InstalledUpiApp[] }>
  openUpiApp(options: { packageName: string }): Promise<void>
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

export async function getInstalledUpiApps(): Promise<InstalledUpiApp[]> {
  if (!isAndroid()) return []
  return (await UpiIntent.getInstalledUpiApps()).apps
}

export async function openUpiApp(packageName: string): Promise<void> {
  if (!isAndroid()) throw new Error('Opening an installed UPI app is available only in the Android app.')
  await UpiIntent.openUpiApp({ packageName })
}

export async function copyText(value: string): Promise<void> {
  await Clipboard.write({ string: value })
}

export async function openCameraSettings(): Promise<void> {
  await BarcodeScanner.openSettings()
}

export async function scanPayeeVpa(): Promise<string> {
  if (!Capacitor.isNativePlatform()) throw new Error('QR scanning is available in the Android app.')
  let permissions = await BarcodeScanner.checkPermissions()
  if (permissions.camera !== 'granted' && permissions.camera !== 'limited') {
    permissions = await BarcodeScanner.requestPermissions()
  }
  if (permissions.camera !== 'granted' && permissions.camera !== 'limited') {
    throw new CameraPermissionDeniedError()
  }
  let scanned: Promise<string>
  let resolveScan!: (upiId: string) => void
  let rejectScan!: (error: Error) => void
  scanned = new Promise<string>((resolve, reject) => {
    resolveScan = resolve
    rejectScan = reject
  })
  const barcodeListener = await BarcodeScanner.addListener('barcodesScanned', ({ barcodes }) => {
    for (const barcode of barcodes) {
      const upiId = extractVpaFromUpiUri(barcode.rawValue || barcode.displayValue)
      if (upiId) {
        resolveScan(upiId)
        return
      }
    }
    rejectScan(new Error('No valid UPI ID was found in the scanned QR.'))
  })
  const errorListener = await BarcodeScanner.addListener('scanError', ({ message }) => rejectScan(new Error(message || 'QR scanning failed.')))
  document.body.classList.add('barcode-scanner-active')
  try {
    await BarcodeScanner.startScan({ formats: [BarcodeFormat.QrCode] })
    return await scanned
  } finally {
    document.body.classList.remove('barcode-scanner-active')
    await BarcodeScanner.stopScan().catch(() => undefined)
    await barcodeListener.remove()
    await errorListener.remove()
  }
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
