# CLAUDE.md — Centering Manager

> Detailed implementation context and guardrails for future Claude Code sessions. Read
> [`APPLICATION_CONTEXT.md`](APPLICATION_CONTEXT.md) first for the portable product overview,
> then use this file for implementation details and deliberate design choices. Keep both files
> aligned with the current source whenever a significant change is made; source code is authoritative.

## What this is

A mobile-first PWA for centering / shuttering contractors ("Meistri") who manage
multiple small-building sites with non-permanent workers. It
tracks **buildings → molds (floors) → work (attendance)**, **workers** and their pay,
**owners** and what they owe, and reads money in/out from the contractor's *separate*
personal-finance transaction app to show **profit per building** and **what they're owed**.
The app supports an admin account owner and tenant-scoped membership roles.

## Stack & architecture

- **React + Vite + TypeScript**, **Tailwind** + a hand-rolled **shadcn/ui-style** kit
  (Radix primitives in `src/components/ui/`). Routing is `BrowserRouter` + `<Routes>`.
- **Firebase Authentication, Firestore, and Cloud Functions** — account-scoped cloud persistence
  and trusted server operations. Raw domain records are admin-only until role-specific projections
  and rules are implemented.
- **PWA** via `vite-plugin-pwa` (installable + offline). Also packaged as an **Android APK**
  via **Capacitor** in CI.
- Pure business logic lives in `src/lib/compute/` and is **unit-testable** (no React or database) —
  see the `*.test.ts` files run by **vitest** (`npm run test`). Screens load data with Firestore
  snapshot hooks (`src/lib/hooks.ts`) and pass arrays into those pure functions. Writes go
  through `src/lib/repo.ts` (consistent ids/timestamps).

**This is a separate app from the transaction app.** It must **never modify** the transaction
app. It only **reads** that app's exported backup, **one-way**, through a local file picker on the
Sync screen. Finance import is not connected to Google Drive or Google Picker. Decryption happens
in memory; only `Construction` transactions are persisted.

### Key files
```
src/lib/
  db.ts          Dexie schema (currently v3) + migrations + seed (settings, otherExpenseTypes)
  types.ts       domain types
  crypto.ts      AES-256-GCM / PBKDF2-SHA256 (200k) + decryptFlexible()  ← txn-app interop point
  sync.ts        read txn backup → extractConstruction() → upsert by UUID (+ importFingerprint); throws descriptive diagnostics (names the categories/keys it saw) when "Construction" is missing or the shape is unexpected
  backup.ts      this app's own data — plain-JSON { version, exportedAt, data:{...tables} } (buildDataBackup/restoreDataBackup) AND the encrypted envelope cwm-backup-v1 (buildBackupEnvelope/restoreFromText). Used by both Export/Import and Google Drive — BOTH honor the encrypt toggle (plain or encrypted) + verifyEnvelopePassphrase() for the pre-overwrite check on encrypted Drive backups
  theme.ts       light/dark theme — applyTheme()/storedTheme() toggle the `dark` class on <html> (+ color-scheme), persist to settings.theme (Dexie) and mirror to localStorage['cwm-theme'] for the flash-free inline boot script in index.html. Default dark
  files.ts       platform-aware saveToDownloads()/saveBinaryToDownloads() — web Blob download / Android @capacitor/filesystem write to the public Downloads (Directory.ExternalStorage `Download/`, falling back to app-External when scoped storage blocks it) + downloadStamp() (YYYYMMDD-HHmmss filenames)
  weeklyPdf.ts   native weekly-summary print — lazy jspdf + jspdf-autotable render the selected week to a LANDSCAPE PDF, written to the app CACHE dir via @capacitor/filesystem and handed to @capacitor/share (the Android print/share intent). Sharing from Cache (NOT a public Downloads path) is what makes native print work — a Downloads file:// URI throws Android's FileUriExposedException. Web keeps window.print(); this module is only imported on native so jspdf never enters the web bundle (workbox globIgnores keep the PDF libs out of the web PWA precache)
  toast.ts       framework-agnostic toast store (toast.success/error/info + useToasts) so non-React code (drive.ts) can notify too. Every variant uses an OPAQUE (bg-card) background so messages stay legible over scrolled content
  repo.ts        create/update helpers, setWorkerWage, attendance block-clash guard, categoryMap CRUD
  hooks.ts       Dexie useLiveQuery hooks
  select.ts      shared selectors (byId, groupBy, buildingName, computeBuilding, currentMold)
  autoAdvance.ts status↔date runtime: runAutoAdvance() + startDailyAutoAdvance() (load/midnight/foreground); also auto-starts a mold from its earliest attendance date
  native.ts      Capacitor wrappers (isNative, hardware back button, app-state, best-effort landscape orientation lock)
  biometric.ts   WebAuthn (web) / Capacitor biometric (native) unlock
  drive.ts       Google Drive — web GIS token client / Android Chrome Custom Tab + deep link; backs up this app to the user's private appDataFolder (scope `drive.appdata`); in-memory token, userinfo, revoke-on-disconnect, 401 retry; client id from VITE_GOOGLE_CLIENT_ID only
  env.ts         defensive VITE_* access (Google client id / redirect)
  compute/       shifts.ts · food.ts · wage.ts · status.ts · balance.ts · profit.ts · weekly.ts (+ *.test.ts)
src/components/  UI kit + shell (AppShell, BottomNav, SideNav, BackButtonHandler, LockGate, PageHeader, FormScaffold, PeriodSelector + PeriodPicker, …)
src/screens/     Dashboard, buildings/, molds/, workers/, owners/, attendance/, payments/, settings/, Weekly, More, Settings
```

**Responsive shell (`AppShell` + `SideNav` + `BottomNav`):** mobile-first single `max-w-md` column with the
bottom tab bar below `md`; at `md+` the bottom bar is hidden and a left **SideNav** (Home/Buildings/Workers/
Owners/Attendance/Payments/Weekly/Settings) appears, with content constrained to `max-w-4xl` and the
Dashboard's analytical sections flowing into two columns (`xl:grid-cols-2`). `SideNav` is a `<nav>` so the
print stylesheet (which hides `nav`) drops it on paper. Focused **forms** use `FormScaffold`; passing
**`wide`** (e.g. the Attendance form) switches it from the full-bleed mobile column to a centered
`md:max-w-3xl` container with multi-column field grids and a right-aligned button row on desktop.

## Data model (Dexie, all keyed on UUID `id`)

- **buildings** — `id, ownerId?, location?, startDate?, endDate?, ratePerSqft?, status, photoThumb?, notes?`.
  `startDate`/`endDate` are derived from mold dates except for a manually completed/closed building's
  stamped `endDate`. **No stored name** — the display name is **derived** as `"{owner.name} - {location}"`
  via `buildingName()` in `select.ts`, so editing the owner or location updates it everywhere.
- **molds** (one mold = one floor) — `id, buildingId, floorName, order, startDate?, completedDate?, removedDate?, sqft?,
  billAmount?, billPdfLink?, bill?: MoldBill, workStatus, paymentStatus, notes?`. The in-app measurement bill is
  stored inline; `billAmount`/`sqft` are synchronized from its calculated totals.
- **workers** — `id, name, type(Helper|Carpenter|Outsider), wageHistory[], phone?, active, photoThumb?,
  foodMode, foodBreakfast, foodLunch, foodPerDay?, foodPerWeek?, maxDaysPerWeek, foodHistory?, notes?`.
  **`wageHistory` is `{ effectiveFrom, dailyWage }[]`** (effective-dated, §7) — read via
  `wageOnDate()` / `currentWage()` (`compute/wage.ts`), never `[0]`.
- **owners** — `id, name, phone?, location?, photoThumb?, notes?`
- **attendance** (= "work done") — `id, workerId, buildingId, moldId?, date, shiftFrom?, shiftTo?,
  blocks[], dayFraction, notes?`. A worker can't have the **same block twice on a date** — enforced
  in `repo.ts` (`blocksTakenOnDay`/`assertNoBlockClash`) and surfaced in the form.
- **syncedTransactions** — `id (the txn UUID), date, dateTime?, amount, direction, txnType?,
  subCategory (our mapped type), typeName? (raw source name), importFingerprint?, description?, tags?,
  lastSeenAmount, assignmentStatus(unassigned|assigned|needsReview), buildingId?, moldId?, workerId?,
  materialDescription?, otherExpenseType?, source?, settlementMode?, status?, payeeVpa?, payeeName?,
  settlementEntityId?, mergedBankTxnId?, originatedInApp?, reconciliationCandidateIds?`. Imported legacy
  rows without status count as confirmed. Provisional, failed, and duplicate rows do not enter calculations.
- **categoryMap** — `id, sourceName, type` (txn sub-category NAME → our `SubCategory`)
- **otherExpenseTypes** — `id, name` (seeded `FinanceCost`, `Theft`)
- **settings** (single row `id:'app'`) — shift blocks, default food, `collectAlertDays`, `weekStartsOn`,
  `encryptBackup?` (default true — controls Export/Import AND Google Drive backup encryption),
  `theme?` ('light'|'dark', default 'dark' — UI theme, applied via the `dark` class on <html>; see "Theme"),
  `appLock { enabled, method('pin'|'biometric'), pinHash?, salt?, webauthnCredId?, relockMinutes? }`,
  `driveEmail?`, `lastDriveSyncAt?`; `googleClientId?` is deprecated and unused.

> **No `dailyFood` table.** Food is day-wise but **computed live** (group attendance by worker+date,
> union the blocks) — identical result to a materialized store, no denormalization to keep in sync.
> See "Why" below. Codes (short slugs) were removed from buildings/workers/owners — assignment is by
> selecting the entity in-app.

**Dexie migrations** (`db.ts`): the current database schema is **v3**. The v2 migration drops
stored building names/codes, converts the old single `dailyWage` to effective-dated `wageHistory`,
and adds `categoryMap` plus the `importFingerprint` index. The v3 migration splits the mold work
lifecycle into `startDate`, `completedDate`, and `removedDate`, and renames the old
`Done/Removed` state to `Material Removed`. The app's JSON backup version is separately defined
as v2 in `backup.ts`; do not confuse it with the Dexie schema version.

## Core business logic

**Shifts → dayFraction** (`compute/shifts.ts`): 3 configurable blocks (default 06:00–09:00,
09:30–13:00, 14:00–18:00), each = 0.5 day. A from–to time auto-maps to blocks (≥50% overlap);
blocks are also toggled manually. `dayFraction = 0.5 × blocks worked, capped at 1.5` (3rd block
is OT at **normal** rate).

**Meals (day-wise, §6):** computed from the **union of all blocks worked that day** (across
buildings), once per worker per day — **breakfast needs BOTH blocks 1 and 2; lunch needs BOTH 2
and 3.** So `{1,2}→breakfast`, `{2,3}→lunch`, `{1,2,3}→both`, **`{1,3}→none`** (block 2 is required
for any meal). `mealFlags()` in `shifts.ts`.

**Food (calculated, `compute/food.ts`)** — three modes, all day-wise:
- `meal`: breakfast/lunch amounts per the day's union (above).
- `fixedPerDay`: `foodPerDay × the day's union day-fraction`.
- `fixedPerWeek`: per ISO-week, `foodPerWeek × (Σ day-fractions that week / maxDaysPerWeek)`.

**Effective-dated wages (`compute/wage.ts`, §7):** `wageOnDate(worker, date)` = the entry with the
greatest `effectiveFrom ≤ date` (fallback: earliest rate). Editing a wage **appends** an entry
(`repo.setWorkerWage` / `withWage`), so past attendance keeps its old rate.

**Two separate money layers (DO NOT merge them):**

- **Worker balance — cash settlement** (`compute/balance.ts`):
  `owed = wage (Σ dayFraction × wageOnDate) + calculated food`;
  `paid = Σ assigned txns with subCategory ∈ {Wage, Advance, Food}`;
  `balance = owed − paid`. **Transport & Rent assigned to a worker do NOT affect the balance** —
  they're provisions → overhead.
- **Profit — accrual / cost-based** (`compute/profit.ts`):
  per building `margin = OwnerReceipts − attendance labour` (labour from **attendance** at the
  **wage effective on each attendance date**, never from wage payments); business-wide
  `overhead = calculated food + Transport + Rent + Material + OtherExpense`;
  `total profit = Σ building margins − overhead`.

**No-double-count rules (load-bearing — keep them true):**
1. **Food is counted once**, as a *calculated* cost in overhead. A `Food` *transaction* only
   reduces the worker's balance; it is never re-added as a cost.
2. **Building labour comes from attendance** (effective-dated wage), not from `Wage` transactions.
3. **Wage/Advance/Food transactions are cash settlement** (balance only), never re-added as cost.

`compute/weekly.ts` builds the payroll register: per-worker day fractions for the configured week
(Monday–Sunday by default), totals, wage (per-day at the effective rate, with a `wageChangedMidWeek` flag),
food, paid (transactions dated that week),
current, previous balance (cumulative before the week), final balance. **`screens/Weekly.tsx`** renders
this wide table with week prev/next. **Only workers with attendance that week (`totalDays > 0`) are
listed**; a "Show all active workers" toggle reveals everyone (incl. zero-day workers carrying a
balance), and the stat cards + table footer foot to the *displayed* rows (`sumRows`). It also has a
**Maximize** button (full-screen, landscape-optimized overlay that best-effort-locks the device to
landscape via `native.ts`, stays horizontally scrollable, and supports **pinch- and button-zoom** (CSS
`zoom`; pinch uses non-passive touch listeners so it doesn't fight page zoom) **plus one-finger
drag-to-pan** — Pointer Events on the `touch-action: none` container start a drag past a >5px threshold,
set pointer capture, and adjust scrollLeft/Top; a 2nd pointer yields to the pinch handler and the
scrollbars remain a fallback) and a **Print** button. **Print is platform-aware:** on **web** it's
`window.print()` (the `@media print` sheet in `index.css` — `@page { size: landscape }`, app chrome
hidden, a `table-layout: fixed` `.weekly-print-table` scaled so every column fits); on **native** the
WebView can't open the system print dialog, so `lib/weeklyPdf.ts` renders the selected week to a landscape
PDF (jspdf + jspdf-autotable), writes it to the app **Cache** dir (`@capacitor/filesystem`), and hands
that file to the Android share/print sheet (`@capacitor/share`). Sharing from **Cache** (not a public
Downloads path) is the fix for the `FileUriExposedException` that previously broke native print.

**Measurement bills (`compute/bill.ts` + `screens/bills/`):** a floor's bill is stored **inline on the
mold** (`Mold.bill: MoldBill`) so it rides along with backups/sync automatically. A bill = ordered,
collapsible/reorderable **sections** (Slab, Beams, Columns…), each with L×H×No rows, plus flat-amount
**extras**, a `ratePerSqft` (prefilled from the building), and an optional **advance deduction** (manual
or referencing tracked receipts via `receiptsForMold()`). Measurements accept **decimal or ft-in** entry
(`2.11` = 2′ 11″, inches capped at 11, toggle per bill); raw dims are never rounded — only **row/section
totals round UP to the nearest 0.25 sqft** (`quarterUp()`). All math is pure & unit-tested
(`compute/bill.test.ts`). Saving goes through **`repo.saveMoldBill()`**, which persists the bill and
**syncs `mold.billAmount` + `mold.sqft`** from `billTotals()` — so payment status, outstanding, and all
existing money flows pick the bill up with zero special-casing. Screens: **`BillEditor`**
(`/molds/:id/bill`, focused route without bottom nav) to create/update, **`MoldBillView`**
(`/molds/:id/bill/view`) and **`BuildingBillView`** (`/buildings/:id/bill`, consolidated roll-up of all
floor bills + building grand total) to view/print. Print uses `<thead>/<tfoot>` on `.bill-print-table`
so the company head + signature foot repeat on every page; bills print **portrait** (a
`usePortraitPrint()` hook injects an `@page` override, since the global print sheet is landscape for the
weekly register). Entry points: a bill icon + "Consolidated bill" action on **BuildingDetail**, and a
bill icon + Bill/Create-bill button beside the dates on **MoldDetail**. The pre-existing external
**`billPdfLink`** (open a Drive/PDF link) is kept intact on both MoldDetail and the bill editor.

**Period selector (`components/PeriodSelector` + `PeriodPicker`):**
prev/next steps; tapping the label opens a picker (calendar week-picker, month grid, or decade year
grid, defaulting to the current period). Used by the Dashboard money/overhead sections and the profit
breakdown; the chosen `Period` (`compute`/`dates.ts` helpers) scopes those figures.

## Status ↔ date engine (`compute/status.ts` + `autoAdvance.ts`, §4)

Status and dates stay in sync **both directions** and auto-advance as real dates arrive.

- **Date → status** (pure, in `status.ts`): mold `startDate / completedDate / removedDate` derive
  `Not Started / In Progress / Completed / Material Removed`. Building work status rolls up from
  molds; manual On Hold is preserved until work resumes, and manual Completed/Closed are terminal.
  Mold payment status is independent of dates — `deriveMoldPaymentStatus` derives Not Billed /
  Billed / Partly Paid / Paid from bill amount and assigned owner receipts.
- **Status → date** (`buildingDatesForStatusChange` / `moldDatesForStatusChange`): forms set the
  corresponding date when a status is selected. Mold In Progress sets `startDate`, Completed sets
  `completedDate`, and Material Removed sets `removedDate`; manually completing/closing a building
  stamps its `endDate`.
- **Auto-advance** (`autoAdvance.runAutoAdvance`): on app load, at local midnight, and on foreground
  (`startDailyAutoAdvance`, mounted in `LockGate`), recompute and persist any changed status. A
  building **auto-Closes** when Completed AND every mold is Paid (`shouldAutoClose`). Forms call
  `runAutoAdvance()` after save so payment/work status reconcile immediately.
- **Attendance auto-starts a mold (§4):** a mold that is Not Started but has attendance recorded
  began on its **earliest attendance date** — `runAutoAdvance` stamps that `startDate`
  (`moldStartFromAttendance` in `status.ts`, never overriding an existing one), which flips the mold
  to In Progress and cascades the building roll-up + derived building `startDate` (min mold start) in
  the same pass. `repo.ts` attendance create/update/delete therefore call `runAutoAdvance()`, so
  logging work on an all-Not-Started building moves it to In Progress automatically.

## Transaction integration convention

- The txn app exports `{ data: { categories:[{id,name,parentID}], transactions:[{id, dateTime,
  categoryId, subCategoryId, amount, txnType, importFingerprint, tags, …}] } }`. Category IDs are
  export-local: resolve each transaction's IDs through that file's own categories table and persist
  the IDs/names as provenance only. Never assume a fixed ID or category name.
- **Sync** (`sync.ts`): `extractConstruction()` retains its public legacy name but filters by the
  account-configured import tag (default `construction`, case-insensitive), resolves category and
  subcategory names via the export table, and maps names through `categoryMap` (correct any in
  **Settings → Category mapping**). It **upserts by `id` (UUID), NEVER `slNo`**. New `id` → `unassigned`. Existing `id` whose
  `amount !== lastSeenAmount` → **`needsReview`** (keeps the prior assignment). `importFingerprint`
  is a secondary identity signal: if an assigned txn's `id` disappears and a new txn shares its
  fingerprint, the **assignment carries across**. The passphrase is **optional** — a plain-JSON
  backup is read directly.
- **Review queue** = `unassigned` + `needsReview`. Assignment fields are chosen **by subCategory**
  (`SUBCATEGORY_FIELDS`): OwnerReceipt→building(+mold); Wage/Advance/Food/Transport/Rent→worker;
  Material→free-text; OtherExpense→type (add-new). All entity pickers are autocomplete `Combobox`es.
- Exact name and saved owner/worker alias matches can be auto-assigned only when unique and valid;
  ambiguous matches remain in review. OwnerReceipt auto-assign additionally requires one eligible
  active building with exactly one floor. Assigned history uses account-scoped cursor pagination.
- **Assigned tab filters** (`screens/payments/Payments.tsx`): a **date-range** filter + a **multi-select
  category** filter — the 7 base sub-categories plus one chip per OtherExpense type (FinanceCost, Theft, …)
  plus a catch-all **Other** (uncategorised OtherExpense). Category keys (`Transport`, `other:FinanceCost`,
  `other:__rest__`, …) double as deep-link params: the screen accepts `?tab=assigned&cat=<key>&from=&to=`,
  used by the Dashboard overhead lines.
- **Attendance list filters** (`screens/attendance/AttendanceList.tsx`): main row = worker + building +
  date range; **Advanced** = mold/floor (scoped to the chosen building) — same pattern as Buildings/Workers.
- **⚠️ The one crypto interop point:** `crypto.ts → decryptFlexible()`. Built without a real sample
  export — if a real encrypted file fails, adjust `CRYPTO_FIELD_NAMES` / `PACKED_LAYOUT`. Field-name
  detection for the JSON shape lives in `sync.ts` (`*_KEYS`).

## Statuses & dashboard

- **Building:** `Yet to Start, In Progress, On Hold, Completed, Closed` (Closed = work done AND fully paid).
- **Mold work:** `Not Started, In Progress, Completed, Material Removed`. **Mold payment** (auto-derived): `Not Billed,
  Billed, Partly Paid, Paid`.
- **Dashboard** (`screens/Dashboard.tsx`): operational top first — active buildings (derived name,
  current mold + statuses, running margin, "unpaid ₹X" badge), a **Go-collect** list (Material Removed &
  not Paid past `collectAlertDays`, default 18, with aging), and a "transactions to assign: N" nudge —
  then the **money** section: total profit after overhead, receivables, money owed to workers, this
  week's wages, overhead, profit by building. Closed buildings are hidden from the top. The **overhead**
  block is a **clickable list**: transaction-backed lines (Transport / Rent / Material + one line per
  OtherExpense type — FinanceCost / Theft / … — + a catch-all "Other") deep-link to the Assigned-Payments
  list filtered by that category **and** the overhead period's date range; the **Food** line is a
  *calculated* figure (not a transaction) so it opens a per-worker food breakdown dialog for the period
  instead (`FoodBreakdownDialog`). On wide screens the money/overhead/profit/you-owe sections lay out in
  two columns.

## App lock, biometrics & Google Drive

- **App lock** (`LockGate.tsx`): a PIN (PBKDF2 hash) is the base + fallback. **Biometric unlock**
  (`biometric.ts`) layers on top — **WebAuthn** platform authenticator on web (credential id in
  `appLock.webauthnCredId`; ceremony success = unlock, no server), a **Capacitor biometric plugin**
  on the APK (lazy-loaded). The app **re-locks** after being backgrounded longer than `relockMinutes`
  (default 2) via `visibilitychange` + native `appStateChange`.
- **Hardware back button** (`native.ts` + `components/BackButtonHandler.tsx`): Back **always funnels to
  Home and only ever exits from Home**. On a nested/detail page it pops router history; on a top-level
  tab other than Home (`/buildings`, `/workers`, `/payments`, `/more`) or when history is exhausted it
  redirects to `/`; on Home the first Back shows a "Press back again to exit" toast and a second Back
  within ~2s calls `exitApp()` (Android). In-app history depth is read from `history.state.idx` (React
  Router v6) for reliable WebView detection.
- **Google Drive** (`drive.ts`): backup/restore for THIS app's data in the user's private Drive
  `appDataFolder`, using only the `drive.appdata` scope. `driveConfigured()` requires
  `VITE_GOOGLE_CLIENT_ID`; there is no in-app or per-device client-ID setting (`settings.googleClientId`
  is deprecated and retained only for old stored rows). Web/PWA sign-in uses Google Identity Services;
  Android uses a Chrome Custom Tab and returns through `public/oauth-redirect.html` to the
  `app.centering.manager://oauth-success` deep link. Native sign-in also requires
  `VITE_OAUTH_REDIRECT_URL` to point to the hosted redirect page. The shared app client ID identifies
  the application; users authenticate to their own Google accounts. Tokens are **in-memory only**
  (expiry tracked with a 5s skew); `connectDrive()` fetches profile information, `disconnectDrive()`
  revokes the token, and `authedFetch()` retries once on 401 and maps common 403 errors. Backup and
  restore honor `settings.encryptBackup`: encrypted backups use a passphrase (minimum 8 characters)
  and the app envelope; when encryption is off, Drive stores plain JSON after a warning. The fixed
  backup file is `construction-backup.json.enc` in `appDataFolder`. Before replacing an existing
  encrypted backup, the app verifies the passphrase so a typo cannot overwrite the only restorable
  copy. Finance import remains a separate local-file operation on the Sync screen; the app does not
  read another app's private Drive data. Drive actions report success/failure through toasts.
- **Export / Import** (`backup.ts` + `files.ts`): there is **no separate local backup/restore** — data already
  persists in IndexedDB. **Settings → Data** offers **Export** and **Import** plus an **"Encrypt backup /
  export"** toggle (`settings.encryptBackup`, default ON; turning it OFF shows a warning that the file will
  be readable by anyone). **Export** writes a timestamped `centering-export-YYYYMMDD-HHmmss.json` to
  **Downloads** (web Blob download / Android `saveToDownloads()`): encrypted via the envelope when the toggle
  is on (prompts a passphrase, min 8), plain JSON when off. **Import** picks a file, auto-detects encrypted
  (`ciphertext`) vs plain — prompting for the passphrase only when encrypted — then **replaces all local
  data** behind a destructive-confirm dialog (`restoreFromText()` / `restoreDataBackup()`). **Google Drive
  backup now honors the SAME `encryptBackup` toggle:** encrypted via the envelope (passphrase, min 8) when
  on, plain JSON when off (gated behind an unencrypted-backup warning dialog). Drive **restore** downloads
  the file, auto-detects encrypted vs plain (`isEncryptedBackup()` — shared with Import), and prompts for a
  passphrase only when encrypted; the pre-overwrite passphrase check runs only against an existing
  *encrypted* backup. No crypto is duplicated — both paths reuse `backup.ts` / `crypto.ts`.

## Theme (light / dark)

Both themes ship via the existing CSS-variable strategy — light tokens in `:root`, dark under `.dark`
(`index.css`), Tailwind `darkMode: 'class'`. `lib/theme.ts` (`applyTheme`/`storedTheme`) toggles the `dark`
class on `<html>` (and sets `color-scheme`). The choice persists in **`settings.theme`** (Dexie — so it
travels with Export/Drive backups) and is **mirrored to `localStorage['cwm-theme']`** so the tiny inline
script in `index.html` applies it **before first paint** (no flash). **Default is dark** (the app's original
look); `LockGate` reconciles the DOM from the persisted setting on boot (covers post-restore drift), and
**Settings → Appearance** flips it live. No chart library is used — every surface reads semantic tokens, so
both themes work without per-component overrides.

## Deployment

- **Web (Vercel):** import the repo (Vite preset); push to `main` → auto-build & deploy. `vercel.json`
  adds the SPA fallback rewrite.
- **Android APK (Capacitor + GitHub Actions):** `.github/workflows/build-apk.yml` → Node 20 / JDK 17 /
  Android SDK → `npm install` (a `package-lock.json` is present; the workflow currently uses `npm install`)
  → `npm run build` → `npx cap add android`
  (`android/` not committed) → **decode signing keystore** (`ANDROID_KEYSTORE_B64` → `android/app/release.keystore`)
  → `scripts/patch-android.sh` (idempotent: SDK versions, INTERNET permission, OAuth deep-link, **version +
  signing**) → **`npx @capacitor/assets generate --android`** (adaptive launcher icons from `assets/` — must run
  AFTER the signing patch and BEFORE sync) → `npx cap sync android` (pulls in `@capacitor/app`, the biometric
  plugin, `@capacitor/share`) → `./gradlew assembleDebug` → artifact **`centering-debug-apk`**; on `v*` tags
  attach to a Release. `capacitor.config.ts`: appId `app.centering.manager` (**never change — keeps in-place
  updates working**), appName "Centering Manager", webDir `dist`.
- **Consistent APK signing (so updates install in-place — no "package conflict"):** because `android/` is
  regenerated every run (each `assembleDebug` would otherwise pick a fresh random debug key), `patch-android.sh`
  **appends an extra `android {}` block** to `app/build.gradle` that (a) sets `versionCode` from
  `CWM_VERSION_CODE` (= `github.run_number`, always increasing) + a readable `versionName` (`CWM_VERSION_NAME`),
  and (b) when `android/app/release.keystore` exists, declares a `release` signingConfig reading
  `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` from the env and applies it to
  **both `debug` and `release` build types** — so every APK carries the **same signature**. With no keystore
  secret set the build still succeeds on the default debug key (no signature stability, but no breakage).
- **Env vars / CI secrets:**
  - `VITE_GOOGLE_CLIENT_ID`, `VITE_OAUTH_REDIRECT_URL` — optional Google Drive backup configuration.
    The client ID is the shared public app identifier and is read from the build environment only; there
    is no Settings override. The redirect URL points to the hosted `public/oauth-redirect.html` and is
    required for Android Custom-Tab sign-in. In Google Cloud, configure a Web OAuth client, enable the
    Drive API, and allow the `drive.appdata` scope. `VITE_*` values ship in the client bundle (they are
    not secrets); `env.ts` reads them defensively so builds work when Drive is not configured.
  - **Android signing secrets** (GitHub repo → Settings → Secrets → Actions): `ANDROID_KEYSTORE_B64` (base64 of the
    `.jks`/`.keystore`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Generate once with
    `keytool` and keep them forever — re-generating the key changes the signature and breaks in-place updates.

## App identity & icons

- **Display name is "Centering Manager"** (short name "Centering"). Set in `capacitor.config.ts` (`appName`,
  drives Android `app_name`), the PWA manifest in `vite.config.ts` (`name`/`short_name`), `index.html`
  `<title>`, and a few UI/footer strings (`SideNav`, `Settings`, `More`). The Android **package / `appId`
  stays `app.centering.manager`** so updates install in place — **renaming is display-only.**
- **Icon source art lives in `assets/`** (the `@capacitor/assets` convention): `icon-only.png` (full-bleed,
  used for PWA "any" + apple-touch + favicons), `icon-foreground.png` + `icon-background.png` (amber→orange
  gradient) for the Android **adaptive** icon and the **maskable** PWA icon.
  - **Web/PWA PNGs** are generated by `scripts/gen-pwa-icons.mjs` (sharp) into **`public/icons/`**
    (`icon-192/512` "any", `icon-512-maskable` = foreground-over-background, `apple-touch-icon`, `icon-16/32`)
    and wired into the manifest `icons` array + `index.html`. We do **not** use `@capacitor/assets generate
    --pwa` for these — it emits WebP and tags every icon "any maskable" without a real safe-zone composite.
  - **Android adaptive icons** are generated in CI by `npx @capacitor/assets generate --android` (run after
    the signing patch, before `cap sync`). `android/` is gitignored, so this is CI-only.
  - Brand color is **`#F97316`** (`theme_color`, manifest `background_color`/splash, `index.html` theme-color).
- **⚠️ Do not confuse the display name with the backup format marker.** `backup.ts` stamps every envelope with
  `app: 'centering-work-manager'` and validates it on restore — that literal is a **format id**, independent of
  the display name / `package.json` name. Changing it would make existing local + Google-Drive backups
  un-restorable. Leave the three `'centering-work-manager'` literals in `backup.ts` alone.

## Why (deliberate decisions — don't undo)

- **Separate apps / read-only toward the txn app / UUID `id` not `slNo`:** keeps the txn app clean;
  `slNo` re-sequences on backdated inserts, UUIDs survive re-import and let amount-change re-flagging
  and fingerprint carry-over work.
- **Derived building names:** the name is `{owner} - {location}` so renaming an owner or fixing a
  location updates it everywhere with zero data drift; no stale stored copy.
- **Effective-dated wages (`wageHistory`):** raising a worker's rate must not retroactively change the
  cost of past attendance, so wages are versioned and labour is computed at the rate effective on each
  attendance date.
- **Food calculated day-wise, not transactional, not a stored table:** food derives from attendance +
  per-worker config so it's consistent in the weekly register and overhead and never double-counted
  with a `Food` cash payment. Computing it live (vs. a materialized `dailyFood` row) avoids a
  denormalized store that would have to be recomputed and kept in sync on every attendance write.
- **Overhead as a separate business-wide bucket** (not per-building): food/transport/rent/material/
  other aren't cleanly attributable to one building; per-building would distort margins.
- **Mold payment status auto-derived from bill + receipts:** there's one source of truth (the assigned
  OwnerReceipts vs. the bill), so there's no manual status to drift out of sync.

## Known limitations & roadmap

- **Google Drive sign-in and backup (web and Android) are implemented but unverified end-to-end** — testing
  requires a configured `VITE_GOOGLE_CLIENT_ID`, OAuth consent/API setup, a hosted redirect page for Android,
  and real browser/device verification. Web uses GIS; Android uses the Custom-Tab/deep-link flow.
- **Reading the finance app's Drive backup is out of scope by design** — that app's private Drive data is
  not accessible through this app's `drive.appdata` integration. Finance import remains a manual local-file step.
- **Native biometric is unverified on-device** — the web WebAuthn path is testable; the APK path uses a
  Capacitor plugin that needs a real device/build to confirm.
- `decryptFlexible()` is heuristic until validated against a **real encrypted** txn export.
- The latest observed web build emitted a 701.90 kB main JS chunk (211.37 kB gzipped), above Vite's 500 kB
  warning threshold, plus a warning that `compute/bill.ts` is both dynamically and statically imported. These
  figures can change with dependencies/source updates; rerun `npm run build` before making performance claims.
  The PDF libraries are lazy-loaded for native print and excluded from the web PWA precache. Route-level
  code-splitting remains a possible optimization.
- **Native weekly print + Android signing are unverified on-device** — they build and the web/typecheck/test
  paths pass, but the landscape-PDF share intent and the consistent-keystore in-place update need a real device
  + the four `ANDROID_*` secrets set in CI to confirm.

## Run / build / test / deploy locally

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # → dist/ (+ service worker)
npm run preview    # serve the built app
npm run typecheck  # tsc --noEmit
npm run test       # vitest — pure compute unit tests

# Android (needs Android SDK + JDK 17 locally; CI does this automatically):
npm run build && npx cap add android && npm run android:patch && npx cap sync android
cd android && ./gradlew assembleDebug   # → android/app/build/outputs/apk/debug/app-debug.apk
```

---

## Additional implementation notes: bills and transaction assignment

### Transaction tags
`SyncedTransaction.tags?: string[]` stores the raw tags from the FinSight export. `sync.ts` parses
them via `TAGS_KEYS`/`normTags()` and persists them on every insert and update. They are shown in
both the `ReviewRow` list item and the `AssignPopup` header so context is always visible while assigning.

### Payment review — popup assign flow
The review queue (`screens/payments/Payments.tsx`) now shows a **`ReviewRow`** compact list.
Tapping a row opens **`AssignPopup`** (`screens/payments/AssignPopup.tsx`):
- **Tag pre-matching** — `suggestFromTags()` scans tags against worker/owner/building/floor names
  and pre-fills fields. Suggestions only; user confirms.
- **`Assign & next`** — saves and advances to the next transaction.
- **`Assign & close`** — saves and closes the popup.
- Arrow navigation in the popup header to browse the queue without assigning.
- Deduplication: unchanged — strictly on UUID `id`; tags never affect dedup.

### Worker effective-dated food history
`Worker.foodHistory?: FoodEntry[]` (`{ effectiveFrom, amount }[]`) mirrors `wageHistory`. Helpers
in `repo.ts`: `setWorkerFoodAmount`, `editWorkerFoodAmount`, `removeWorkerFoodAmount`. `compute/food.ts`
uses `foodBaseOnDate()` to resolve the effective amount per date; falls back to flat fields when no
history exists. UI in `WorkerForm.tsx` mirrors the wage-history section.

### Floor sort order
`Mold.order?: number` — editable in `MoldForm.tsx`. `useMolds()` already sorts by `order`. The
consolidated bill view also sorts billed floors by `order` explicitly.

### Bill rendering — three paths
All three renderers (React preview, web print, Android jsPDF) must be kept in sync:

1. **React preview** (`BillView.tsx`) — `FloorSheet` JSX + `PrintWrap` thead/tfoot wrapper.
2. **Web print** — same React DOM via `window.print()`; `index.css` `@media print` rules apply.
   `.bill-foot { position: fixed; bottom: 0 }` repeats the signature on every printed page.
3. **Android PDF** (`billPdf.ts`) — `shareBillPdf()` + `drawPageHead()` + `drawSignatureFoot()`
   post-pass loop draws the signature on every page. Font size and row padding are threaded via
   `BillPdfSheet.fontSize` / `BillPdfSheet.rowPad` into all autoTable `styles`.

### Bill header (all paths)
- No building-details info block.
- Header: bill date left, contact right.
- Centered title: `{buildingName} — {floorName}` (single) / `{buildingName} — Bill Summary` (consolidated).

### Consolidated bill
- No layout designer — only font/row-size sliders.
- Floors rendered in `sortOrder` (ascending by `mold.order`).
- Summary table: **Floor | Area | Amount | Extras | Advance | Total**.

### Bill preview zoom / pan
`useBillZoomPan()` hook wraps both `MoldBillView` and `BuildingBillView` bill cards:
- `−` / `+` buttons + Ctrl+wheel adjust CSS `scale()` transform.
- Pointer drag pans the `overflow-auto` wrapper.
- Multi-column measurement tables are contained within the wrapper (no overflow outside the page border).

### Dark-mode contrast fixes
- Inactive category chips: `text-foreground/70` (was `text-muted-foreground`).
- Tag text in `ReviewRow`: `text-muted-foreground` (was `/70` opacity).
- Tag chips in `AssignPopup`: `bg-secondary border border-border font-medium text-secondary-foreground`.

