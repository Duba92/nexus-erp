import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '@/src/lib/db';
import {
  ensureDefaultAccounts,
  validateJournalLines,
  postJournalEntry,
  reverseJournalEntry,
  computeFinancialStatements,
} from '@/src/lib/accounting';
import { computeEthiopianIncomeTax } from '@/src/pages/Payroll';

describe('Double-Entry Accounting & Ethiopian Payroll Calculations', () => {
  beforeEach(async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  });

  it('rejects unbalanced or negative journal lines', () => {
    expect(() =>
      validateJournalLines([
        { accountId: 'a1', accountCode: '1000', accountName: 'Cash', debit: 100, credit: 0 },
        { accountId: 'a2', accountCode: '4000', accountName: 'Sales', debit: 0, credit: 90 },
      ])
    ).toThrow(/Unbalanced journal entry/i);

    expect(() =>
      validateJournalLines([
        { accountId: 'a1', accountCode: '1000', accountName: 'Cash', debit: -10, credit: 0 },
        { accountId: 'a2', accountCode: '4000', accountName: 'Sales', debit: 0, credit: -10 },
      ])
    ).toThrow(/cannot be negative/i);
  });

  it('posts balanced entries, updates account balances, computes statements, and cleanly reverses entries', async () => {
    const accounts = await ensureDefaultAccounts('comp-acc');
    const cash = accounts.find((a) => a.code === '1000')!;
    const equity = accounts.find((a) => a.code === '3000')!;
    const revenue = accounts.find((a) => a.code === '4000')!;
    const expense = accounts.find((a) => a.code === '5100')!;

    await postJournalEntry({
      companyId: 'comp-acc',
      description: 'Initial owner capital',
      lines: [
        { accountId: cash.id!, accountCode: cash.code, accountName: cash.name, debit: 50000, credit: 0 },
        { accountId: equity.id!, accountCode: equity.code, accountName: equity.name, debit: 0, credit: 50000 },
      ],
      actorId: 'admin-1',
    });

    const revEntry = await postJournalEntry({
      companyId: 'comp-acc',
      description: 'Cash service revenue',
      lines: [
        { accountId: cash.id!, accountCode: cash.code, accountName: cash.name, debit: 10000, credit: 0 },
        { accountId: revenue.id!, accountCode: revenue.code, accountName: revenue.name, debit: 0, credit: 10000 },
      ],
      actorId: 'admin-1',
    });

    await postJournalEntry({
      companyId: 'comp-acc',
      description: 'Office rent payment',
      lines: [
        { accountId: expense.id!, accountCode: expense.code, accountName: expense.name, debit: 2500, credit: 0 },
        { accountId: cash.id!, accountCode: cash.code, accountName: cash.name, debit: 0, credit: 2500 },
      ],
      actorId: 'admin-1',
    });

    const allAccounts = await db.accounts.where('companyId').equals('comp-acc').toArray();
    const allEntries = await db.journalEntries.where('companyId').equals('comp-acc').toArray();
    const statements = computeFinancialStatements(allAccounts, allEntries);

    expect(statements.trialBalance.isBalanced).toBe(true);
    expect(statements.incomeStatement.revenue).toBe(10000);
    expect(statements.incomeStatement.expenses).toBe(2500);
    expect(statements.incomeStatement.netIncome).toBe(7500);
    expect(statements.balanceSheet.assets).toBe(57500);
    expect(statements.balanceSheet.isBalanced).toBe(true);

    // Reverse revenue entry and verify Trial Balance remains balanced
    await reverseJournalEntry(revEntry.id!, { id: 'admin-1' });
    const postRevAccounts = await db.accounts.where('companyId').equals('comp-acc').toArray();
    const postRevEntries = await db.journalEntries.where('companyId').equals('comp-acc').toArray();
    const postRevStatements = computeFinancialStatements(postRevAccounts, postRevEntries);

    expect(postRevStatements.trialBalance.isBalanced).toBe(true);
    expect(postRevStatements.incomeStatement.revenue).toBe(0);
    expect(postRevStatements.balanceSheet.assets).toBe(47500);
  });

  it('computes Ethiopian progressive payroll income tax brackets accurately', () => {
    expect(computeEthiopianIncomeTax(600)).toBe(0);
    expect(computeEthiopianIncomeTax(1000)).toBe(40);
    expect(computeEthiopianIncomeTax(5000)).toBe(697.5);
    expect(computeEthiopianIncomeTax(15000)).toBe(3750);
  });
});
