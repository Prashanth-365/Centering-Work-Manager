import { describe, expect, it } from 'vitest'
import { extractConstruction } from './sync'

function financeBackup(categoryId = 21, subcategoryId = 27) {
  return JSON.stringify({
    version: 1,
    data: {
      categories: [
        { id: categoryId, name: 'Owner Receipts', parentId: null },
        { id: subcategoryId, name: 'Subba Reddy', parentId: categoryId },
      ],
      transactions: [
        {
          id: 43,
          dateTime: 1718900500000,
          categoryId,
          subCategoryId: subcategoryId,
          amount: 50000,
          txnType: 'credit',
          description: 'Owner advance',
          tags: ['Construction'],
        },
        {
          id: 44,
          dateTime: 1718900600000,
          categoryId,
          subCategoryId: subcategoryId,
          amount: 300,
          txnType: 'debit',
          tags: ['Personal'],
        },
      ],
    },
  })
}

describe('extractConstruction (tagged Finance export)', () => {
  it('joins category IDs to this export and selects transactions by tag', () => {
    const rows = extractConstruction(financeBackup())
    expect(rows.map((row) => row.id)).toEqual(['43'])
    expect(rows[0]).toMatchObject({
      dateTime: 1718900500000,
      amount: 50000,
      direction: 'credit',
      financeCategoryId: '21',
      financeCategory: 'Owner Receipts',
      financeSubcategoryId: '27',
      financeSubcategory: 'Subba Reddy',
      typeName: 'Subba Reddy',
      tags: ['Construction'],
    })
  })

  it('matches the configured tag case-insensitively', () => {
    const backup = JSON.parse(financeBackup())
    backup.data.transactions[0].tags = ['cOnStRuCtIoN']
    expect(extractConstruction(JSON.stringify(backup))).toHaveLength(1)
  })

  it('uses the configured tag and resolves names when export-local IDs change', () => {
    expect(extractConstruction(financeBackup(501, 909))[0]).toMatchObject({
      financeCategoryId: '501',
      financeSubcategoryId: '909',
      financeCategory: 'Owner Receipts',
      financeSubcategory: 'Subba Reddy',
    })
  })

  it('supports a custom import tag', () => {
    const backup = JSON.parse(financeBackup())
    backup.data.transactions[0].tags = ['Projects']
    expect(extractConstruction(JSON.stringify(backup), 'projects')).toHaveLength(1)
  })

  it('returns an empty result for a valid export with no matching tags', () => {
    const backup = JSON.parse(financeBackup())
    backup.data.transactions.forEach((txn: { tags: string[] }) => { txn.tags = ['Personal'] })
    expect(extractConstruction(JSON.stringify(backup))).toEqual([])
  })

  it('reports when the export shape is missing categories or transactions', () => {
    expect(() => extractConstruction(JSON.stringify({ data: { transactions: [] } }))).toThrow(/categories/i)
  })

  it('rejects invalid JSON', () => {
    expect(() => extractConstruction('{ not json')).toThrow(/not valid JSON/i)
  })
})

