// ---------------------------------------------------------------------------
// Domain types for the Centering Manager.
// Everything is keyed on UUID `id`. Money is stored as plain numbers (rupees).
// Dates are ISO 'yyyy-MM-dd' strings; times are 'HH:mm'.
// ---------------------------------------------------------------------------

export type BuildingStatus =
  | 'Yet to Start'
  | 'In Progress'
  | 'On Hold'
  | 'Completed' // work done
  | 'Cleared' // work done AND fully paid
  | 'Closed' // @deprecated legacy value retained for existing status consumers

export type MoldWorkStatus = 'Not Started' | 'In Progress' | 'Completed' | 'Material Removed' | 'Cleared'
export type MoldPaymentStatus = 'Not Billed' | 'Billed' | 'Partly Paid' | 'Paid'

export type WorkerType = 'Helper' | 'Carpenter' | 'Outsider'
export type FoodMode = 'meal' | 'fixedPerDay' | 'fixedPerWeek'

export type TxnDirection = 'credit' | 'debit'
export type AssignmentStatus = 'unassigned' | 'assigned' | 'needsReview'
export type SettlementSource = 'financeImport' | 'manualCash' | 'manualOnline' | 'upiInApp' | 'inApp'
export type SettlementMode = 'cash' | 'online'
export type SettlementStatus = 'confirmed' | 'provisional' | 'failed' | 'duplicate'
export type AccountRole = 'admin' | 'owner' | 'worker' | 'staff'
export type PermissionLevel = 'none' | 'view' | 'edit'
export type PermissionSection =
  | 'ownAttendance'
  | 'ownWageFoodPayments'
  | 'ownWeeklyBalance'
  | 'submitAttendance'
  | 'theirBuildings'
  | 'floorProgress'
  | 'bills'
  | 'receiptsOutstanding'
  | 'assignedBuildings'
  | 'submitAttendanceForSite'

export type AccountPermissions = Partial<Record<PermissionSection, PermissionLevel>>

export interface AccountMember {
  accountId: string
  uid: string
  role: AccountRole
  linkedEntityId?: string
  permissions?: AccountPermissions
  active: boolean
  createdAt: number
}

export interface AuditFields {
  accountId: string
  createdAt: number
  createdBy: string
  updatedAt: number
  updatedBy: string
  deletedAt: number | null
  deletedBy: string | null
}

export interface AccountScoped {
  accountId: string
}

export type DomainRecord<T> = T & AccountScoped & AuditFields

/** Predefined subCategories from the transaction app (category === "Construction"). */
export type SubCategory =
  | 'OwnerReceipt'
  | 'Wage'
  | 'Advance'
  | 'Food'
  | 'Transport'
  | 'Rent'
  | 'Material'
  | 'OtherExpense'

/**
 * A building has NO stored name. Its display name is DERIVED live as
 * `"{owner.name} - {location}"` (see `buildingName()` in select.ts), so editing
 * the owner's name or the location updates it everywhere automatically.
 */
export interface Building extends Partial<AuditFields> {
  id: string
  accountId?: string
  ownerId?: string
  location?: string
  /** Derived from the earliest mold start date unless manually overridden. */
  startDate?: string
  /** Set to the final qualifying receipt date when the building is cleared, unless overridden. */
  endDate?: string
  startDateOverride?: string
  endDateOverride?: string
  ratePerSqft?: number
  status: BuildingStatus
  photoThumb?: Blob
  notes?: string
  createdAt: number
  updatedAt: number
}

/** Measurement-bill units: decimal feet, or feet-inches entry (2.11 = 2' 11"). */
export type BillUnit = 'dec' | 'ftin'

/** One measurement row: L × H × No. Dimensions are ALWAYS stored as decimal feet
 * (ft-in entry is converted on input). Empty string = not yet entered. */
export interface BillRow {
  l: number | ''
  h: number | ''
  no: number | ''
}

/** A named measurement section (Plinth, Sajja Nintel, Roof Slab, …). */
export interface BillSection {
  id: string
  name: string
  rows: BillRow[]
  collapsed?: boolean
}

/** Extra line item billed as qty × rate (Steps, Column Gabdi, …). */
export interface BillExtra {
  name: string
  qty: number | ''
  rate: number | ''
}

/** The measurement bill for one mold/floor. Stored inline on the mold (not a
 * separate table) so it travels with backups automatically. Saving a bill
 * syncs `mold.billAmount` (grand total) + `mold.sqft` (total area), which the
 * auto-derived payment status and receivables already consume. */
export interface MoldBill {
  /** ₹ per sqft applied to the summed section area. */
  rate: number
  unit: BillUnit
  sections: BillSection[]
  extras: BillExtra[]
  /** Advance deducted on the printed bill. Defaults from the assigned
   * OwnerReceipt txns for the mold but is user-editable. */
  advance: number
  /** ISO date shown as the bill date (top-left of the printed header).
   * Defaults to today if absent. User-editable in BillEditor. */
  billDate?: string
  updatedAt: number
}

/** A mold is exactly one floor. Plinth/sump/lift/steps roll into that floor's mold. */
export interface Mold extends Partial<AuditFields> {
  id: string
  accountId?: string
  buildingId: string
  floorName: string
  order: number
  /** Work began (centering erected). Drives Not Started → In Progress. */
  startDate?: string
  /** Slab cast/poured (centering still in place). Drives In Progress → Completed. */
  completedDate?: string
  /** Centering de-shuttered — work fully finished. Drives Completed → Material Removed. */
  removedDate?: string
  sqft?: number
  billAmount?: number
  billPdfLink?: string
  /** In-app measurement bill (§bill). Optional — molds may instead only carry
   * a billAmount + billPdfLink entered manually. */
  bill?: MoldBill
  workStatus: MoldWorkStatus
  paymentStatus: MoldPaymentStatus
  notes?: string
  createdAt: number
  updatedAt: number
}

/** A wage rate effective from a date. Editing a wage APPENDS an entry — past
 * attendance keeps costing the rate that was effective on its own date (§7). */
export interface WageEntry {
  effectiveFrom: string // 'yyyy-MM-dd'
  dailyWage: number
}

/** A food configuration snapshot effective from a date (mirrors WageEntry for wages).
 * The full food mode and all relevant amounts are stored so the computation can
 * accurately reproduce costs for any historical date without depending on the
 * current flat food fields. */
export interface FoodEntry {
  effectiveFrom: string // 'yyyy-MM-dd'
  foodMode: FoodMode
  // meal mode
  foodBreakfast: number
  foodLunch: number
  // fixedPerDay mode
  foodPerDay: number
  // fixedPerWeek mode
  foodPerWeek: number
  maxDaysPerWeek: number
}

export interface Worker extends Partial<AuditFields> {
  id: string
  accountId?: string
  name: string
  type: WorkerType
  /** Rate history, sorted ascending by effectiveFrom. Use `wageOnDate()` /
   * `currentWage()` (compute/wage.ts) to read — never index [0] blindly. */
  wageHistory: WageEntry[]
  phone?: string
  vpa?: string
  payeeName?: string
  bankLabel?: string
  active: boolean
  photoThumb?: Blob
  notes?: string
  // Food configuration
  foodMode: FoodMode
  foodBreakfast: number // counts if the day's blocks include BOTH 1 and 2 (default 50)
  foodLunch: number // counts if the day's blocks include BOTH 2 and 3 (default 100)
  foodPerDay?: number // for fixedPerDay
  foodPerWeek?: number // for fixedPerWeek
  maxDaysPerWeek: number // default 10
  /** Optional effective-dated food-amount overrides (per-worker). When present,
   * `foodAmountOnDate()` returns the entry effective on that date; otherwise
   * the flat foodBreakfast/foodLunch/foodPerDay/foodPerWeek fields apply. */
  foodHistory?: FoodEntry[]
  createdAt: number
  updatedAt: number
}

export interface Owner extends Partial<AuditFields> {
  id: string
  accountId?: string
  name: string
  phone?: string
  location?: string
  photoThumb?: Blob
  notes?: string
  createdAt: number
  updatedAt: number
}

/** "Work done" — one attendance entry per worker per (part of a) day. */
export interface Attendance extends Partial<AuditFields> {
  id: string
  accountId?: string
  workerId: string
  buildingId: string
  moldId?: string
  date: string
  shiftFrom?: string
  shiftTo?: string
  blocks: number[] // subset of [1,2,3]
  dayFraction: number // 0.5 * blocks.length, capped at 1.5
  notes?: string
  createdAt: number
  updatedAt: number
}

/** Snapshot + assignment of a Construction transaction read from the txn app backup. */
export interface SyncedTransaction extends Partial<AuditFields> {
  id: string // the txn's UUID — primary key here too. NEVER slNo.
  accountId?: string
  source?: SettlementSource // optional only for legacy snapshots; absent means finance import
  settlementMode?: SettlementMode
  status?: SettlementStatus // absent legacy/imported rows are treated as confirmed
  payeeVpa?: string
  payeeName?: string
  /** Stable resolved owner/worker/type ID used for exact payment reconciliation. */
  settlementEntityId?: string
  mergedBankTxnId?: string
  originatedInApp?: string
  reconciliationCandidateIds?: string[]
  reconciliationReviewedSeparate?: boolean
  financeCategoryId?: string
  financeCategory?: string
  financeSubcategoryId?: string
  financeSubcategory?: string
  date: string
  dateTime?: number // original unix timestamp from the txn app, when available
  dateOverride?: string
  amount: number
  amountOverride?: number
  locallyDeleted?: boolean
  direction: TxnDirection
  txnType?: TxnDirection // raw debit/credit as read from the source
  subCategory: SubCategory | string // our mapped type
  typeName?: string // the raw source sub-category name (pre-mapping)
  importFingerprint?: string // secondary identity signal for dedupe / assignment carry-over
  /** Shared ID for one owner payment assigned to one or more floor children. */
  splitGroupId?: string
  /** Source transaction retained as the original import/manual payment. */
  splitSourceId?: string
  /** Source is review-only; child records are floor-level receipts. */
  splitRole?: 'source' | 'child'
  splitTotalAssigned?: number
  splitRemainingAmount?: number
  /** Remainder explicitly accepted as an advance, separate from floor receipts. */
  splitAdvanceAmount?: number
  description?: string
  descriptionOverride?: string
  /** Tags from the finance app export (array of strings, any order).
   * Used for auto-matching entities (worker/owner/building) in the review popup. */
  tags?: string[]
  lastSeenAmount: number
  assignmentStatus: AssignmentStatus
  // assignment fields (depend on subCategory)
  buildingId?: string
  moldId?: string
  workerId?: string
  materialDescription?: string
  otherExpenseType?: string
  firstSeenAt: number
  updatedAt: number
}

export interface OtherExpenseType extends Partial<AuditFields> {
  id: string
  accountId?: string
  name: string
}

/** Maps a transaction-app sub-category NAME → our SubCategory type (§8). User
 * can fix any auto-match in Settings → Category Mapping. Keyed on normalized name. */
export interface CategoryMap extends Partial<AuditFields> {
  id: string
  accountId?: string
  sourceName: string // the sub-category name as it appears in the txn app
  type: SubCategory // what we treat it as
  kind?: 'financeCategory' | 'legacySubcategory'
}

export interface FinanceSubcategoryValue extends Partial<AuditFields> {
  id: string
  accountId?: string
  constructionCategory: SubCategory
  value: string
}

export interface TransactionAlias extends Partial<AuditFields> {
  id: string
  accountId?: string
  financeCategory: string
  financeSubcategory: string
  constructionCategory: SubCategory
  targetType: 'owner' | 'worker'
  targetId: string
}

export interface ShiftBlock {
  index: number // 1,2,3
  from: string // 'HH:mm'
  to: string
}

export type AppLockMethod = 'pin' | 'biometric'

export interface AppLockConfig {
  enabled: boolean
  method?: AppLockMethod // 'pin' (default) or 'biometric' (WebAuthn / native), PIN is fallback
  pinHash?: string // base64 PBKDF2 hash
  salt?: string // base64
  webauthnCredId?: string // base64url credential id for the platform authenticator
  relockMinutes?: number // re-prompt after the app has been backgrounded this long (default 2)
}

export interface Settings {
  id: 'app'
  shiftBlocks: ShiftBlock[]
  defaultFoodBreakfast: number
  defaultFoodLunch: number
  defaultFoodPerDay: number
  defaultFoodPerWeek: number
  defaultMaxDaysPerWeek: number
  collectAlertDays: number // default 18
  weekStartsOn: number // 1 = Monday
  financeImportTag?: string // tag selecting finance transactions; defaults to "construction"
  /** Encrypt backups with a passphrase (default true). Governs BOTH the local
   * Export file AND the Google Drive backup: when false, each is written as plain
   * JSON (with a warning). Restore/Import auto-detect encrypted vs plain. */
  encryptBackup?: boolean
  /** UI theme. Defaults to dark (the app's original look). Applied via the `dark`
   * class on <html>; mirrored to localStorage for a flash-free boot. */
  theme?: 'light' | 'dark'
  appLock: AppLockConfig
  /** @deprecated Legacy field retained so existing settings data still parses. */
  googleClientId?: string
  /** @deprecated Legacy Drive metadata retained for compatibility with old settings. */
  driveEmail?: string
  /** @deprecated Legacy Drive metadata retained for compatibility with old settings. */
  lastDriveSyncAt?: number
  updatedAt: number
}
