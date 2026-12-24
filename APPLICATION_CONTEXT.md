# Centering Manager — Application Context

> Read this first before making AI-assisted changes. It describes the product and current implementation at a high level. For deeper implementation constraints and historical decisions, also read [`CLAUDE.md`](CLAUDE.md). When this document and code disagree, verify the live code and update the documentation rather than relying on stale notes.

## Product at a glance

Accounts are tenant-scoped and support admin, owner, worker, and staff membership roles. Non-admin portal data and attendance submissions are served through trusted Cloud Functions; Firestore rules deny direct non-admin domain reads.

The app is a PWA and can also be packaged as an Android app. Web Firebase Authentication provides Google admin sign-in and phone team sign-in; Android uses native Firebase Authentication, then exchanges its verified ID token for a JavaScript Firebase session through an App Check-protected callable. Cloud Functions provision accounts and serve role-scoped portal data. Android Firebase providers, signing fingerprints, Play Integrity, and device validation must be configured before launch. Account data export is available; import/restore and Drive integration are deferred.

The separate personal-finance/transaction app remains the source of financial transactions. Centering Manager can read a user-selected exported backup and assign its Construction transactions, but must never write to or modify that other app.

## Technology and entry points

- React 18, TypeScript, Vite, React Router 6.
- Tailwind CSS, CSS-variable themes, Radix UI primitives, and a small in-house component kit.
- Firebase Authentication, Firestore, and Cloud Functions for tenant-scoped persistence and trusted operations.
- Vitest for unit tests; calculation modules are deliberately framework- and database-independent.
- `vite-plugin-pwa` for the installable/offline web app; Capacitor 6 for Android packaging and native plugins.
- Web Crypto for encrypted export and finance-backup decryption.

Useful starting files:

- `src/main.tsx` — React bootstrap.
- `src/App.tsx` — route definitions and application-wide gates.
- `src/components/AppShell.tsx` — shared browsing layout and navigation shell.
- `src/lib/types.ts` — domain model and settings types.
- `src/components/AuthGate.tsx` — Google authentication and account resolution.
- `src/lib/firebase.ts` — Firebase initialization.
- `src/lib/firestoreData.ts` — account-scoped Firestore access and audit stamping.
- `src/lib/repo.ts` — create/update/delete operations and persistence invariants.
- `src/lib/hooks.ts` — reactive Firestore snapshot hooks consumed by screens.
- `functions/src/index.ts` — trusted account provisioning, access, portal, attendance, service-control, and scheduled lifecycle functions.
- `src/lib/compute/` — pure business calculations and their unit tests.

## User-facing areas and routes

Routes are defined in `src/App.tsx`. Most browsing pages render inside `AppShell`; data-entry flows are focused full-screen routes without the normal bottom navigation.

| Area | Main routes | Purpose |
| --- | --- | --- |
| Dashboard | `/` | Active-site overview, work/collection alerts, assignment queue nudge, receivables, worker balances, period totals, overhead, and building margins. |
| Buildings and floors | `/buildings`, `/buildings/:id`, `/molds/:id` | Manage sites, owners/locations, floors, work lifecycle, receipts/bills, and site-level summaries. A mold represents one floor. |
| Owners | `/owners`, `/owners/:id` | Maintain owner contact/details and inspect related work/receipts. |
| Workers | `/workers`, `/workers/:id` | Maintain worker details, activity, wage/food histories, attendance, and assigned transactions. |
| Attendance | `/attendance` | Record and filter worker work by date, site, floor, and shift blocks. Attendance is the source for labor cost and calculated food. |
| Payments | `/payments`, `/payments/sync`, `/payments/new`, `/payments/confirm` | Review imported transactions and pending/duplicate outcomes; browse cursor-paged completed history; record payments and split owner receipts across floors. |
| Weekly payroll | `/weekly` | Select a week and review per-worker days, wages, food, payments, and cumulative balances; print/share the register. |
| Profit | `/profit` | Inspect period-filtered profit and its building/overhead breakdown. |
| Measurement bills | `/molds/:id/bill`, `/molds/:id/bill/view`, `/buildings/:id/bill` | Create/edit a floor measurement bill, view/print a floor bill, or view/print a consolidated building bill. |
| More and settings | `/more`, `/settings` | Secondary navigation and app configuration, including shift/food defaults, reporting/collection settings, transaction category mappings, appearance, app lock, and account data export. |

New and edit forms are separate routes, for example `/buildings/new`, `/workers/:id/edit`, and `/attendance/new`. Check `src/App.tsx` before adding or moving a screen so its shell and navigation behavior remain intentional.

## Architecture and data flow

1. Screens obtain live account data using Firestore `onSnapshot` helpers in `src/lib/hooks.ts`.
2. Domain calculations are performed by pure functions in `src/lib/compute/`. Screens pass the relevant arrays and settings into those functions; calculations should not be reimplemented ad hoc inside JSX.
3. Mutations generally go through `src/lib/repo.ts`, which centralizes IDs, server audit stamps, wage/food history handling, and related writes. Use the repository boundary rather than direct Firestore writes from screens.
4. Firestore is the cloud source of truth. Domain documents live in `accounts/{accountId}/{collection}/{uuid}` and are filtered by account and soft-delete state. Membership documents live in `accountMembers/{accountId}_{uid}`; auth account indexes are maintained by trusted Functions.
5. Names and summaries may be derived rather than stored. In particular, buildings have no stored name: `buildingName()` in `src/lib/select.ts` derives it from owner and location.
6. Photos are kept as small thumbnail Blobs. Backup serialization handles Blobs explicitly; new binary data needs equivalent backup/restore handling.

Domain subcollections are `buildings`, `molds`, `workers`, `owners`, `attendance`, `syncedTransactions`, `otherExpenseTypes`, and `categoryMap`; settings live at `accounts/{accountId}/settings/app`. IDs are UUID strings. Dates are ISO `yyyy-MM-dd`; time values are `HH:mm`; money is represented as numbers (rupees).

Core relationships:

- A building may reference an owner and contains molds/floors.
- A mold belongs to a building and can contain its measurement bill inline.
- Attendance references a worker and building, and optionally a mold.
- Imported transactions are stored as snapshots with a mapped category and optional assignment to a building/mold, worker, material description, or other-expense type.
- In-app settlements are stored in the same account-scoped `syncedTransactions` collection through `repo.ts`. They carry a source, cash/online mode, and confirmed/provisional/failed/duplicate status. Missing status on legacy imports means confirmed.
- Owner receipts split across floors keep the original transaction as a source record and create floor-assigned child records in the same collection. The source has no building/floor assignment; only children contribute floor receipts. `splitGroupId` links the group, `splitSourceId` links a child to its source, and source summary fields track allocated, remaining, and explicitly accepted advance amounts.
- Settings are stored as the single `id: 'app'` document; category mappings and custom other-expense types are account-scoped collections.

## Core workflows

### Work and lifecycle

- Each attendance record identifies a worker, date, building, optional mold, and worked shift blocks. The default day has three configurable blocks; each block is half a day and total day fraction is capped at 1.5.
- Recording attendance on a mold without a start date can establish its start date from the earliest attendance. Pure status/date calculations remain in `src/lib/compute/status.ts`; the server auto-advance runtime is still pending.
- Mold work lifecycle is `Not Started → In Progress → Completed → Material Removed`, driven by start/cast/removal dates. Mold payment status is separately derived from bill amount and assigned owner receipts.
- Building dates are derived from mold dates. Building status rolls up from its molds, while manual On Hold/Completed/Closed behavior has explicit rules. A completed building may auto-close when all molds are paid.

### Workers, wages, food, and weekly balances

- Workers have effective-dated `wageHistory`; labor uses the wage effective on each attendance date. Wage edits should preserve historical rates rather than retroactively changing past labor.
- Food settings support per-meal, fixed-per-day, and fixed-per-week modes, with optional effective-dated food history.
- Per-meal food is computed per worker/day from the union of blocks worked across sites: breakfast requires blocks 1 and 2, lunch requires blocks 2 and 3. Fixed-per-day food scales by day fraction; fixed-per-week food is prorated across work in the week.
- `src/lib/compute/weekly.ts` builds the weekly payroll register. It treats attendance as earned amounts and assigned Wage/Advance/Food transactions as cash settlement, with cumulative prior and ending balances.

### Measurement bills and receivables

- A measurement bill is stored on its mold so it is included in account data export.
- Bills contain named sections and measurement rows (length × height × count), optional flat extras, a per-square-foot rate, unit mode, and advance value. Entry can be decimal feet or feet/inches; stored dimensions are decimal feet.
- Pure bill math is in `src/lib/compute/bill.ts`. Row totals round upward to quarter-square-foot increments; dimensions themselves are not rounded. Saving a bill also synchronizes the mold's `sqft` and `billAmount`, which feed existing receivable/payment-status logic.
- Bill editing, on-screen views, web printing, and native PDF printing have separate rendering paths. Keep those outputs consistent when changing bill fields or layout; details are in `CLAUDE.md`.

### Finance transaction import and assignment

- The Sync screen reads a user-selected finance-app backup. It accepts plain JSON or attempts to decrypt supported encrypted export shapes; decryption occurs in memory and transactions carrying the account-configured import tag (default `construction`) are persisted.
- `src/lib/crypto.ts` → `decryptFlexible()` is the finance-export crypto interoperability point. `src/lib/sync.ts` resolves category IDs against that file's own `categories` table, stores IDs and names as provenance, and maps by resolved names. Numeric category IDs are export-local and are never mapping keys.
- Transactions are keyed by the source UUID `id`, never by a sequence number. New transactions enter the review queue. If an assigned transaction's amount changes it is flagged for review without dropping its assignment. A matching import fingerprint can carry an assignment across a changed transaction ID.
- Category mapping is configurable. Owner receipts can be allocated across floors in one or more buildings; wage/advance/food/transport/rent to a worker; material to a description; other expenses to a custom type. Exact source-name/alias matches may be safely auto-assigned; ambiguous matches remain in review. The Payments screen separates Review from Completed assigned history. Completed rows are fetched in account-scoped Firestore cursor pages as the user scrolls; visible counts and totals cover loaded rows only.
- A split source remains review-only until all of its amount is allocated or its remainder is explicitly recorded as an advance. A remainder not marked as advance remains unassigned. Each floor can appear only once in a group, assignments cannot exceed the source amount or that floor's current outstanding balance, and the source is excluded from floor receipt calculations to prevent double-counting. Group edits replace the child allocations; deleting a group removes its children and restores the source as an unassigned payment. Writes use audited, account-scoped repository operations and trigger reconciliation for affected buildings.
- Imported finance transactions are not writable back to the finance app. Centering Manager's own data can be exported as a backup; restore/import of this app's backup and Google Drive backup integration are not available. Finance import remains a separate local-file operation and does not access another app's private Drive backup.

### Manual payments and settlement reconciliation

- Admins can record manual cash or online payments from `/payments/new`. Owner receipts are cash-only. Online outcomes are chosen explicitly on `/payments/confirm`; a native UPI return is only a suggestion and is never payment proof.
- Manual owner receipts can be split across multiple floors/buildings during entry. Completed payment details support edit/delete; child rows open the split-group editor. Press-and-hold or context-menu selection supports multi-select deletion, which deletes split groups together rather than orphaning child receipts.
- Provisional, failed, and duplicate rows are excluded from calculation inputs; confirmed rows and legacy status-less imports continue to count. Worker screens show provisional totals separately from confirmed balance.
- Reconciliation is read-only against imported finance rows and account-scoped. It requires exact amount, category, ISO date, and equal resolved entity IDs. Worker entity resolution uses exact normalized worker names or explicit matching aliases with a valid worker ID; unresolved/ambiguous names are not fuzzy-matched.
- A unique provisional in-app payment is linked to the imported finance UUID, which remains canonical. A confirmed candidate is presented for duplicate review; multiple candidates remain ambiguous until admin resolution. Fingerprint-based assignment carry-over retires the replaced import row separately from payment merge links.
- Android UPI launch is provided by the small custom Capacitor plugin under `android-plugins/upi-intent/`; `scripts/patch-android.sh` copies and registers it into the generated Android project and adds UPI scheme visibility. The native system chooser is used, and the admin must confirm the payment outcome after returning to the app.

## Money rules that must remain separate

The app intentionally calculates two different things:

1. **Worker cash balance:** earned wage plus calculated food, minus assigned Wage/Advance/Food transactions. Assigned Transport and Rent do not settle worker balance.
2. **Business profit:** each building's owner receipts minus labor cost from attendance; business-wide overhead is calculated food plus Transport, Rent, Material, and OtherExpense transactions.

Do not use wage-payment transactions as labor cost, do not treat food-payment transactions as food cost, and do not count calculated food more than once. Food is included once as a calculated overhead cost; a Food transaction only reduces the worker's cash balance. Overhead is intentionally business-wide rather than assigned to a building. See `src/lib/compute/balance.ts`, `profit.ts`, `food.ts`, and `weekly.ts` before changing financial calculations; preserve or extend their unit tests.

## Settings, security, and platform behavior

- Account data export supports plain JSON or an encrypted app backup. Encryption uses AES-256-GCM with a PBKDF2-SHA256-derived key (200,000 iterations). Backup validation exists, but replacing account data from a backup is unavailable in the multi-tenant app; Google Drive backup integration is also not implemented, and any pre-existing Drive backup is not accessed.
- Google admin sign-in and account provisioning use Firebase Authentication and a callable Cloud Function. The callable also supports account ownership transfer, but no user-facing transfer management UI exists yet.
- Phone access resolution is limited to 10 attempts per phone per hour after Firebase phone authentication. This is not an SMS-send limiter; Firebase Auth quotas and reCAPTCHA controls still apply.
- Settings includes an owner-only account service pause/resume switch. Paused service blocks member account reads and trusted member callables; owner recovery uses dedicated callables.
- Firestore-triggered and daily `Asia/Kolkata` scheduled server reconciliation updates mold/building work and payment status; the daily job seeds missing mold start dates from earliest approved attendance and skips accounts with service paused. Reads are paginated; production scale, index requirements, scheduler execution, and cost are not validated here. The prior client-side `autoAdvance.ts` runtime is not part of the current source.
- Web production App Check uses reCAPTCHA v3. Android uses the Capacitor Firebase Authentication plugin for Google admin and phone team sign-in, bridges verified native ID tokens into the JS Firebase session through an App Check-protected callable, and uses Play Integrity App Check in production. In native development, register the debug App Check token shown by the app in Firebase Console when enforcement is enabled, or keep the relevant service in monitor mode during development. Android requires Firebase Console provider/SHA/Play Integrity setup and `google-services.json` (GitHub Actions secret `GOOGLE_SERVICES_JSON` for generated CI builds); runtime/device validation is still required. iOS native sign-in remains unsupported.
- The app lock supports a PIN hash and optional biometric unlock (WebAuthn on web, Capacitor plugin on Android), with a configurable re-lock interval. It is an app-access gate; Firestore data is protected separately by security rules.
- Theme selection supports light and dark modes. The setting is persisted and mirrored for early theme application.
- Capacitor behavior includes Android back-button handling, app-state integration, native file handling/sharing, platform-specific weekly PDF printing, and a UPI intent chooser. Web print and native PDF print use different paths. UPI apps may omit or vary their returned status fields; real Android device/app testing is required, and the admin must confirm the outcome.

Do not copy secret values into this document or source-control documentation. `VITE_*` variables are client-side configuration, not secret credentials. Android signing material and passwords belong in secure CI secrets, never in the app context.

## Development, testing, and delivery

The current `package.json` scripts are the source of truth:

```sh
npm install
npm run dev         # Vite development server
npm run typecheck   # TypeScript check
npm run test        # Vitest suite
npm run build       # Production/PWA build to dist/
npm run preview     # Preview the production build
npm run build --prefix functions # Compile Firebase Functions
```

Vitest covers pure calculations and import/backup behavior. `tests/firestore.rules.test.mjs` exercises tenant isolation, role boundaries, and paused-account rules using `npm run test:rules`; it requires Java on `PATH`. If the emulator suite has not been run successfully in the current environment, rules remain unverified. Do not treat builds or source tests as production security certification.

- Web deployment is configured for Vercel; `vercel.json` provides the SPA fallback.
- Android is built through Capacitor and `.github/workflows/build-apk.yml`; the generated `android/` project is not the main source of application behavior. Check `capacitor.config.ts` and `scripts/patch-android.sh` for native build wiring.
- `package-lock.json` is present in the repository. Confirm the current CI install command before changing dependency-management instructions.

Known integration limits: Firebase emulator rules require a supported Java runtime; cloud deployment requires Firebase CLI authentication and project configuration; production billing budgets/alerts must be set in the console; Android Firebase Auth/App Check requires project credentials and real-device validation; iOS native sign-in is unsupported; Google Drive OAuth/backup is not implemented; Android-specific biometric/printing/signing behavior needs real-device validation. The flexible finance-export decryptor should be validated against a real encrypted export. Do not claim these paths are end-to-end verified just because builds succeed.

## Guidance for future AI changes

1. Start with this file and `CLAUDE.md`, then inspect the actual route, screen, type, repository helper, and calculation modules involved.
2. Keep finance-app integration read-only. Ask before changing product assumptions or business classifications.
3. Prefer pure functions for new business logic; pass data/settings in and test edge cases without React or Firestore.
4. Route persistence through `src/lib/repo.ts`; preserve indexes and write reconciliation when changing persisted data or status-dependent workflows.
5. Treat wages/food histories, status derivation, payment assignments, backup compatibility, and the two money layers as data-integrity contracts.
6. When adding persisted fields, update types, Firestore rules/indexes, Functions as needed, forms/views, backup compatibility, and tests.
7. Validate with `npm run typecheck`, relevant `npm run test`, and `npm run build` when feasible. Update this context and `CLAUDE.md` when architecture, user workflows, or important invariants change.
