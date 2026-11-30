import { db, roundEtb, type Account, type JournalEntry, type JournalLine, type User } from '@/src/lib/db';
import { syncWrite } from '@/src/lib/syncQueue';

export const DEFAULT_CHART_OF_ACCOUNTS: Array<{
  code: string;
  name: string;
  type: Account['type'];
  normalBalance: Account['normalBalance'];
}> = [
  { code: '1000', name: 'Cash on Hand', type: 'ASSET', normalBalance: 'DEBIT' },
  { code: '1010', name: 'Bank & Mobile Money', type: 'ASSET', normalBalance: 'DEBIT' },
  { code: '1100', name: 'Accounts Receivable & Loans Given', type: 'ASSET', normalBalance: 'DEBIT' },
  { code: '1200', name: 'Inventory Asset', type: 'ASSET', normalBalance: 'DEBIT' },
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', normalBalance: 'CREDIT' },
  { code: '2100', name: 'Sales Tax / VAT Payable', type: 'LIABILITY', normalBalance: 'CREDIT' },
  { code: '2200', name: 'Payroll & Statutory Payable', type: 'LIABILITY', normalBalance: 'CREDIT' },
  { code: '3000', name: "Owner's Equity", type: 'EQUITY', normalBalance: 'CREDIT' },
  { code: '4000', name: 'Sales Revenue', type: 'REVENUE', normalBalance: 'CREDIT' },
  { code: '4100', name: 'Sales Discounts & Returns', type: 'REVENUE', normalBalance: 'DEBIT' },
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE', normalBalance: 'DEBIT' },
  { code: '5100', name: 'Operating Expenses', type: 'EXPENSE', normalBalance: 'DEBIT' },
  { code: '5200', name: 'Payroll Expense', type: 'EXPENSE', normalBalance: 'DEBIT' },
];

export async function ensureDefaultAccounts(companyId: string): Promise<Account[]> {
  const existing = await db.accounts.where('companyId').equals(companyId).toArray();
  const existingCodes = new Set(existing.map((a) => a.code));
  const created: Account[] = [];

  for (const def of DEFAULT_CHART_OF_ACCOUNTS) {
    if (existingCodes.has(def.code)) continue;
    const acc: Account = {
      id: `acc-${def.code}-${companyId}`,
      companyId,
      code: def.code,
      name: def.name,
      type: def.type,
      normalBalance: def.normalBalance,
      balance: 0,
      isSystem: true,
      createdAt: new Date(),
    };
    await db.accounts.put(acc);
    await syncWrite({
      companyId,
      collection: 'accounts',
      docId: acc.id!,
      operation: 'CREATE',
      payload: acc,
    });
    created.push(acc);
  }

  return [...existing, ...created].sort((a, b) => a.code.localeCompare(b.code));
}

export function validateJournalLines(lines: JournalLine[]): { totalDebit: number; totalCredit: number } {
  if (!lines || lines.length < 2) {
    throw new Error('A journal entry must contain at least two lines (debit and credit).');
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (const line of lines) {
    const debit = roundEtb(line.debit);
    const credit = roundEtb(line.credit);
    if (debit < 0 || credit < 0) {
      throw new Error('Journal line debit and credit values cannot be negative.');
    }
    if (debit === 0 && credit === 0) {
      throw new Error(`Journal line for ${line.accountName} must have a non-zero debit or credit.`);
    }
    if (debit > 0 && credit > 0) {
      throw new Error(`Journal line for ${line.accountName} cannot have both debit and credit.`);
    }
    totalDebit = roundEtb(totalDebit + debit);
    totalCredit = roundEtb(totalCredit + credit);
  }

  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new Error(`Unbalanced journal entry: Debits (${totalDebit}) must equal Credits (${totalCredit}).`);
  }

  return { totalDebit, totalCredit };
}

export async function postJournalEntry(params: {
  companyId: string;
  description: string;
  date?: Date;
  referenceId?: string;
  referenceType?: string;
  lines: JournalLine[];
  actorId: string;
  reversesEntryId?: string;
}): Promise<JournalEntry> {
  const { totalDebit, totalCredit } = validateJournalLines(
    params.lines.map((l) => ({ ...l, debit: roundEtb(l.debit), credit: roundEtb(l.credit) }))
  );

  const entryId = crypto.randomUUID();
  const entryNumber = `JE-${Date.now().toString().slice(-6)}-${entryId.slice(0, 4).toUpperCase()}`;
  const entry: JournalEntry = {
    id: entryId,
    companyId: params.companyId,
    entryNumber,
    date: params.date || new Date(),
    description: params.description,
    referenceId: params.referenceId,
    referenceType: params.referenceType,
    lines: params.lines.map((l) => ({
      ...l,
      debit: roundEtb(l.debit),
      credit: roundEtb(l.credit),
    })),
    totalDebit,
    totalCredit,
    status: 'POSTED',
    reversesEntryId: params.reversesEntryId,
    createdBy: params.actorId,
    createdAt: new Date(),
  };

  await db.transaction('rw', [db.journalEntries, db.accounts], async () => {
    await db.journalEntries.add(entry);
    for (const line of entry.lines) {
      const account = await db.accounts.get(line.accountId);
      if (!account) continue;
      const delta =
        account.normalBalance === 'DEBIT'
          ? roundEtb(line.debit - line.credit)
          : roundEtb(line.credit - line.debit);
      const newBalance = roundEtb((account.balance || 0) + delta);
      await db.accounts.update(account.id!, {
        balance: newBalance,
        updatedAt: new Date(),
      });
    }
  });

  await syncWrite({
    companyId: params.companyId,
    collection: 'journalEntries',
    docId: entryId,
    operation: 'CREATE',
    payload: entry,
  });

  for (const line of entry.lines) {
    const updatedAcc = await db.accounts.get(line.accountId);
    if (updatedAcc) {
      await syncWrite({
        companyId: params.companyId,
        collection: 'accounts',
        docId: updatedAcc.id!,
        operation: 'UPDATE',
        payload: updatedAcc,
      });
    }
  }

  return entry;
}

export async function reverseJournalEntry(entryId: string, actor: Pick<User, 'id'>): Promise<JournalEntry> {
  const original = await db.journalEntries.get(entryId);
  if (!original) {
    throw new Error('Journal entry not found');
  }
  if (original.status === 'REVERSED') {
    throw new Error('Journal entry has already been reversed');
  }

  const reversedLines: JournalLine[] = original.lines.map((l) => ({
    accountId: l.accountId,
    accountCode: l.accountCode,
    accountName: l.accountName,
    debit: l.credit,
    credit: l.debit,
  }));

  const reversal = await postJournalEntry({
    companyId: original.companyId,
    description: `Reversal of ${original.entryNumber}: ${original.description}`,
    date: new Date(),
    referenceId: original.referenceId,
    referenceType: 'REVERSAL',
    lines: reversedLines,
    actorId: actor.id || 'system',
    reversesEntryId: original.id,
  });

  await db.journalEntries.update(original.id!, { status: 'REVERSED' });
  await syncWrite({
    companyId: original.companyId,
    collection: 'journalEntries',
    docId: original.id!,
    operation: 'UPDATE',
    payload: { status: 'REVERSED' },
  });

  return reversal;
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  type: Account['type'];
  debit: number;
  credit: number;
}

export function computeTrialBalance(accounts: Account[], entries: JournalEntry[]): {
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
} {
  const netByAccount = new Map<string, number>();

  for (const entry of entries) {
    for (const line of entry.lines) {
      const prev = netByAccount.get(line.accountId) || 0;
      netByAccount.set(line.accountId, roundEtb(prev + line.debit - line.credit));
    }
  }

  const rows: TrialBalanceRow[] = [];
  let totalDebit = 0;
  let totalCredit = 0;

  const sorted = [...accounts].sort((a, b) => a.code.localeCompare(b.code));
  for (const acc of sorted) {
    const netDebit = entries.length > 0
      ? netByAccount.get(acc.id!) || 0
      : acc.normalBalance === 'DEBIT'
      ? acc.balance
      : -acc.balance;

    const debit = netDebit > 0 ? roundEtb(netDebit) : 0;
    const credit = netDebit < 0 ? roundEtb(Math.abs(netDebit)) : 0;
    totalDebit = roundEtb(totalDebit + debit);
    totalCredit = roundEtb(totalCredit + credit);

    rows.push({
      accountId: acc.id!,
      code: acc.code,
      name: acc.name,
      type: acc.type,
      debit,
      credit,
    });
  }

  return {
    rows,
    totalDebit,
    totalCredit,
    isBalanced: totalDebit === totalCredit,
  };
}

export function computeFinancialStatements(accounts: Account[], entries: JournalEntry[]) {
  const tb = computeTrialBalance(accounts, entries);

  const revenue = roundEtb(
    tb.rows
      .filter((r) => r.type === 'REVENUE')
      .reduce((sum, r) => sum + (r.credit - r.debit), 0)
  );
  const expenses = roundEtb(
    tb.rows
      .filter((r) => r.type === 'EXPENSE')
      .reduce((sum, r) => sum + (r.debit - r.credit), 0)
  );
  const netIncome = roundEtb(revenue - expenses);

  const assets = roundEtb(
    tb.rows
      .filter((r) => r.type === 'ASSET')
      .reduce((sum, r) => sum + (r.debit - r.credit), 0)
  );
  const liabilities = roundEtb(
    tb.rows
      .filter((r) => r.type === 'LIABILITY')
      .reduce((sum, r) => sum + (r.credit - r.debit), 0)
  );
  const baseEquity = roundEtb(
    tb.rows
      .filter((r) => r.type === 'EQUITY')
      .reduce((sum, r) => sum + (r.credit - r.debit), 0)
  );
  const totalEquity = roundEtb(baseEquity + netIncome);

  const cashBalance = roundEtb(
    tb.rows
      .filter((r) => r.code === '1000' || r.code === '1010')
      .reduce((sum, r) => sum + (r.debit - r.credit), 0)
  );

  return {
    trialBalance: tb,
    incomeStatement: {
      revenue,
      expenses,
      netIncome,
    },
    balanceSheet: {
      assets,
      liabilities,
      baseEquity,
      retainedEarnings: netIncome,
      totalEquity,
      liabilitiesAndEquity: roundEtb(liabilities + totalEquity),
      isBalanced: assets === roundEtb(liabilities + totalEquity),
    },
    cashFlow: {
      operatingCash: netIncome,
      endingCash: cashBalance,
    },
  };
}
