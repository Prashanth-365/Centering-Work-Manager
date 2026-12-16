import { DEFAULTS, DEFAULT_SHIFT_BLOCKS } from './constants'
import { now } from './ids'
import type { Settings } from './types'

export function defaultSettings(): Settings {
  return {
    id: 'app',
    shiftBlocks: DEFAULT_SHIFT_BLOCKS.map((block) => ({ ...block })),
    defaultFoodBreakfast: DEFAULTS.foodBreakfast,
    defaultFoodLunch: DEFAULTS.foodLunch,
    defaultFoodPerDay: DEFAULTS.foodPerDay,
    defaultFoodPerWeek: DEFAULTS.foodPerWeek,
    defaultMaxDaysPerWeek: DEFAULTS.maxDaysPerWeek,
    collectAlertDays: DEFAULTS.collectAlertDays,
    weekStartsOn: DEFAULTS.weekStartsOn,
    financeImportTag: 'construction',
    encryptBackup: true,
    theme: 'dark',
    appLock: { enabled: false },
    updatedAt: now(),
  }
}
