# Centering Work Manager

A mobile-first PWA for centering / shuttering contractors ("Meistri").
It tracks **buildings → molds (floors) → work (attendance)**, **workers** and their pay,
**owners** and what they owe, and reads money in/out from a separate personal-finance
transaction app to show **profit per building** and **what you're owed**.

The app uses Firebase Authentication, Cloud Functions, and Firestore for account-scoped data.
It never modifies the transaction app — it only *reads* that app's exported backup and assigns
the `Construction` transactions here.

## UPI payments on Android

Worker payments use the manual route by default: copy the worker's UPI ID, open an installed UPI
app, paste the ID, enter the displayed amount, and return to record the verified outcome. A
best-effort one-tap UPI intent is also available, but support varies by app and amount; a returned
app status is not proof of payment. QR scanning requests Android camera permission. If permission
is denied, enable Camera for the app in Android system settings or enter the UPI ID manually.

Before release, verify on a real Android device: first scan shows the system permission prompt;
granting opens the camera scanner; denying shows the explanation and settings button; permanently
denying allows Camera to be enabled from app settings; scanning both a `upi://pay` QR and a plain
`name@bank` QR fills only the UPI ID; detected UPI apps open to their home screens after the bare
UPI ID is copied; the amount copies independently; returning from the UPI app exposes Success,
Pending, and Failed confirmation; and unsupported/failed one-tap requests leave manual payment
available. Also test a manual payment above ₹2,000. Web tests do not exercise these native flows.

## Stack

- React + Vite + TypeScript
- Tailwind CSS + a hand-rolled shadcn/ui-style component kit (Radix primitives)
- Firebase Authentication + Firestore (account-scoped persistence)
- Firebase Cloud Functions (trusted account provisioning; region `asia-south1`)
- PWA via `vite-plugin-pwa` (installable, offline)
- Web Crypto: AES-256-GCM + PBKDF2-SHA256 (200k) for backups and for reading the txn backup

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build → dist/
npm run preview     # serve the built app
npm run typecheck  # tsc --noEmit
npm run test       # Vitest unit tests
npm run build --prefix functions # compile Firebase Functions
npm run test:rules # Firestore emulator rules tests (requires Java)
```

## Firebase setup

Configure `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`,
and `VITE_FIREBASE_APP_ID` in the client environment. Configure Firebase Authentication with
Google and Phone sign-in, then deploy Firestore rules and Functions from the repository root using
the Firebase CLI. Firestore and Functions target `asia-south1`; production deployment requires a
Firebase Blaze project. Keep App Check enabled before allowing production access.

For rules tests, install a supported Java runtime and ensure `java` is on `PATH`, then run
`npm run test:rules`. The suite covers tenant isolation, role boundaries, attendance paths, and
paused-account reads. Passing local tests does not replace deployed-project/device validation.
Configure Firebase billing budgets/alerts in the Firebase or Google Cloud Console; these are not
created by repository deployment. The owner-only **Settings → Account service** switch pauses
member account reads and trusted account callables; the owner can still inspect/resume service.

Android uses the Capacitor Firebase Authentication plugin for Google admin and Phone team login,
bridging verified native Firebase ID tokens to the JavaScript SDK through an App Check-protected
callable. Production App Check uses Play Integrity on Android; web uses reCAPTCHA v3. For Android,
register `app.centering.manager` as a Firebase Android app, enable Google/Phone providers, add SHA-1
and SHA-256 fingerprints for debug and release signing keys, enable Play Integrity App Check, and
download its `google-services.json`. Local builds need `android/app/google-services.json`; generated
CI builds require a GitHub Actions secret named `GOOGLE_SERVICES_JSON` containing that file's JSON.
The APK workflow also requires `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
`VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, and `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` as
GitHub Actions secrets; the Vite config values are public client configuration, while the site key
is used by the web production App Check provider. Register debug App Check tokens in the Firebase
Console for emulator/device development. Native
sign-in and App Check still need real Firebase-project/device verification. iOS native login is not
implemented by this Android launch requirement.

## Deploy (Vercel)

Push the repo and import it on Vercel (framework preset: **Vite**). `vercel.json` already adds
the SPA rewrite so deep links (e.g. `/buildings/:id`) resolve to `index.html`. Build command
`npm run build`, output `dist`. It runs on its own origin, separate from the transaction app.

## Deploy (Firebase Hosting)

Pushes to `main` automatically run `.github/workflows/deploy-firebase-hosting.yml`. The workflow
installs the locked dependencies with `npm ci`, builds the Vite app into `dist/` with the Firebase
client configuration and reCAPTCHA Enterprise site key, then deploys **Hosting only** to the
`centering-manager` project. `firebase.json` serves `dist/` and rewrites SPA routes to `/index.html`.

The workflow uses Google Cloud Workload Identity Federation (GitHub OIDC), not a downloaded
service-account key. Configure a Workload Identity Provider restricted to this GitHub repository
and the `main` branch, authorize it to impersonate a dedicated deploy service account, and grant
that account only the Firebase Hosting deploy permission needed for this target (for example,
Firebase Hosting Admin; do not grant Editor or Functions/Firestore deployment roles). Add these
two GitHub Actions repository secrets:

- `GCP_WORKLOAD_IDENTITY_PROVIDER` — full Workload Identity Provider resource name.
- `GCP_SERVICE_ACCOUNT` — dedicated deploy service account email.

The workflow also requires the existing `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
`VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, and `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`
secrets. These `VITE_*` values are included in the public web bundle; never put service-account
keys, private credentials, or `.env` files in the repository. This workflow does not deploy
Firestore rules or Cloud Functions and does not change the Android APK workflow.

## How money is modelled (no double-counting)

Two **separate** layers — see `src/lib/compute/`:

- **Worker balance (cash settlement):** `owed = wage (Σ dayFraction × wage effective on that date) +
  calculated food`; `paid = Σ assigned Wage/Advance/Food transactions`. Transport & Rent assigned to a
  worker are **provisions** and do **not** affect the balance.
- **Profit (accrual, cost-based):** per building `margin = OwnerReceipts − attendance labour`
  (labour comes from *attendance* at the wage effective on each date, never from wage payments).
  Business-wide `overhead = calculated food + Transport + Rent + Material + OtherExpense`.
  `Total profit = Σ margins − overhead`.
- **Food** is a *calculated* cost (per worker, by mode) — counted **once**, in overhead. A `Food`
  transaction is treated only as cash given to the worker (reduces balance), never re-added as cost.

Day-fraction = `0.5 × blocks worked`, capped at 1.5 (3rd block is OT at normal rate). **Food is
day-wise**, computed from the union of blocks worked that day: **breakfast needs blocks 1 & 2, lunch
needs blocks 2 & 3** (block 2 is required for any meal, so `{1,3}` earns nothing). **Wages are
effective-dated** — editing a worker's rate appends a `wageHistory` entry, so past work keeps its old
**Statuses derive** from dates (`compute/status.ts`) and mold payment status auto-derives from the
bill vs. assigned owner receipts. Firestore write triggers and a daily trusted reconciliation in
`asia-south1` persist lifecycle and payment rollups; the daily job seeds missing mold start dates from
earliest approved attendance and auto-closes fully paid completed buildings. Reads are paged, but
production data-scale, scheduler execution, and billing still need validation.

## Payments and owner-payment splits

The Payments screen separates transactions needing attention (**Review**) from settled assigned
history (**Completed**). Completed history is loaded in account-scoped Firestore cursor pages as the
list scrolls, with category, owner/person, building/floor, date, and settlement-mode filters where
applicable. Loaded counts and totals describe only the rows currently fetched, not an all-time
aggregate. Payment details support editing and deletion; press-and-hold or context-menu selection
supports bulk deletion.

An owner receipt can be allocated across floors in one or more buildings. The original transaction
is retained as a split **source**, while assigned floor **children** carry the building/floor IDs and
are the only split rows counted as floor receipts. The source stores the total allocated, remaining
amount, and any explicitly accepted unassigned advance; it has no floor assignment, so it cannot
double-count in receivables or profit. Unallocated remainder stays unassigned/in Review unless
explicitly recorded as an advance. Split edits replace the group's floor allocations, and deleting a
split group removes its children together and restores the source as an unassigned payment, subject
to safeguards for payments linked to reconciliation records.
Persistence and reconciliation go through account-scoped, audited operations in `src/lib/repo.ts`;
the pure calculation code in `src/lib/compute/` remains unchanged.

## Transaction-app sync — the one interop point ⚠️

`src/lib/crypto.ts → decryptFlexible()` is the **only** place that must agree with how your
transaction app wrote its encrypted export. It auto-detects the common shapes:

- a JSON envelope with `salt` / `iv` / `ciphertext` fields (also nested under `kdf`/`cipher`),
  base64 or hex, with an optional separate GCM `tag`; or
- a packed base64 blob of `salt | iv | ciphertext`.

`src/lib/sync.ts → extractConstruction()` parses the export's `{ categories, transactions }`: it finds
the top-level `Construction` category, maps each child sub-category **name → our type** via the
`categoryMap` (auto-matched on first sight; correct any in **Settings → Category mapping**), keeps the
Construction transactions, and keys everything on the transaction **`id` (UUID)** — never `slNo`. The
**passphrase is optional** (a plain-JSON backup is read directly), and `importFingerprint` carries an
assignment across if a transaction's id changes. A heuristic fallback handles older/unknown shapes.

If a real export does not decrypt or parse, adjust `CRYPTO_FIELD_NAMES` / `PACKED_LAYOUT` in
`crypto.ts` and the `*_KEYS` lists in `sync.ts` to match. Decryption happens **in memory only**;
only the Construction transactions are persisted.

## Backups & security

- **Settings → Data** exports only the signed-in account as encrypted or plain JSON. Import/restore
  is not available in the multi-tenant version, and Google Drive backup integration is not implemented.
  Any pre-existing Drive backup is not accessed or modified.
- **Settings → App lock** sets a PIN (PBKDF2 hash, never stored in plaintext) plus optional
  **biometric unlock** (WebAuthn on web, a Capacitor biometric plugin on the APK; PIN stays as the
  fallback). The app re-locks after being backgrounded a couple of minutes.
- The **Android hardware back button** is wired to navigate history and exit only at a root tab.

## Project layout

```
src/
  lib/
    firebase.ts      Firebase Auth / Firestore / Functions initialization
    firestoreData.ts account-scoped Firestore access and audit stamping
    types.ts         domain types
    crypto.ts        AES-GCM / PBKDF2 + flexible txn decryptor  ← interop point
    sync.ts          read txn backup → map categories → upsert Construction txns by UUID
    backup.ts        account-scoped export, backup validation, and encrypted envelope helpers
    repo.ts          account-scoped audited domain writes, payment assignment and split operations
    hooks.ts         Firestore snapshot hooks
    select.ts        selectors incl. buildingName() (derived names)
    native.ts        Capacitor (back button, app-state)   biometric.ts  WebAuthn / native unlock
    paymentSplit.ts  owner-payment split validation and allocation helpers (pure, vitest-covered)
    compute/         shifts, food, wage, status, balance, profit, weekly  (pure, vitest-covered)
functions/            trusted Firebase callable functions
firestore.rules       Firestore security rules
  components/        UI kit + shell (AppShell, BottomNav, BackButtonHandler, LockGate, …)
  screens/           Dashboard, Buildings, Molds, Workers, Owners, Attendance, Payments, settings/, Weekly, Settings
```
