import React, { useEffect, useMemo, useState } from 'react';
import { db, roundEtb, type Account, type JournalLine } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ensureDefaultAccounts,
  postJournalEntry,
  reverseJournalEntry,
  computeFinancialStatements,
} from '@/src/lib/accounting';
import { recordAuditLog } from '@/src/lib/audit';
import { syncWrite } from '@/src/lib/syncQueue';
import { downloadCsv } from '@/src/lib/csv';
import { formatEtb, preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { useTranslation } from '@/src/lib/i18n';
import { toast } from 'sonner';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/src/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/src/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/src/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import { Badge } from '@/src/components/ui/badge';
import { Plus, Download, RotateCcw, BookOpen, Scale } from 'lucide-react';

export default function Accounting() {
  const { currentCompany, currentUser } = useAuthStore();
  const { formatCurrency } = useTranslation();
  const companyId = currentCompany?.id;
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';

  const [isJeOpen, setIsJeOpen] = useState(false);
  const [isAccOpen, setIsAccOpen] = useState(false);
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const [jeDesc, setJeDesc] = useState('');
  const [jeDate, setJeDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [jeLines, setJeLines] = useState<Array<{ accountId: string; debit: string; credit: string }>>([
    { accountId: '', debit: '', credit: '' },
    { accountId: '', debit: '', credit: '' },
  ]);

  const [accForm, setAccForm] = useState({
    code: '',
    name: '',
    type: 'ASSET' as Account['type'],
  });

  useEffect(() => {
    if (companyId) {
      void ensureDefaultAccounts(companyId);
    }
  }, [companyId]);

  const accounts = useLiveQuery(() => {
    if (companyId) return db.accounts.where('companyId').equals(companyId).sortBy('code');
    if (isSuperAdmin) return db.accounts.orderBy('code').toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const journalEntries = useLiveQuery(() => {
    if (companyId) return db.journalEntries.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.journalEntries.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const statements = useMemo(
    () => computeFinancialStatements(accounts || [], journalEntries || []),
    [accounts, journalEntries]
  );

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !currentUser) return toast.error('Company context required.');
    const normalBalance: Account['normalBalance'] =
      accForm.type === 'ASSET' || accForm.type === 'EXPENSE' ? 'DEBIT' : 'CREDIT';

    const acc: Account = {
      id: `acc-${accForm.code.trim()}-${companyId}`,
      companyId,
      code: accForm.code.trim(),
      name: accForm.name.trim(),
      type: accForm.type,
      normalBalance,
      balance: 0,
      isSystem: false,
      createdAt: new Date(),
    };

    await db.accounts.put(acc);
    await syncWrite({ companyId, collection: 'accounts', docId: acc.id!, operation: 'CREATE', payload: acc });
    await recordAuditLog({
      companyId,
      actor: currentUser,
      action: 'ACCOUNT_CREATED',
      entityType: 'ACCOUNT',
      entityId: acc.id!,
      summary: `Added account ${acc.code} ${acc.name} (${acc.type})`,
    });
    setAccForm({ code: '', name: '', type: 'ASSET' });
    setIsAccOpen(false);
    toast.success('Account added to Chart of Accounts');
  };

  const handlePostJournalEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !currentUser) return toast.error('Company context required.');
    try {
      const builtLines: JournalLine[] = jeLines
        .filter((l) => l.accountId && (Number(l.debit) > 0 || Number(l.credit) > 0))
        .map((l) => {
          const acc = accounts?.find((a) => a.id === l.accountId);
          if (!acc) throw new Error('Invalid account selected');
          return {
            accountId: acc.id!,
            accountCode: acc.code,
            accountName: acc.name,
            debit: roundEtb(Number(l.debit) || 0),
            credit: roundEtb(Number(l.credit) || 0),
          };
        });

      const entry = await postJournalEntry({
        companyId,
        description: jeDesc.trim(),
        date: new Date(jeDate),
        referenceType: 'MANUAL',
        lines: builtLines,
        actorId: currentUser.id!,
      });

      await recordAuditLog({
        companyId,
        actor: currentUser,
        action: 'JOURNAL_POSTED',
        entityType: 'JOURNAL_ENTRY',
        entityId: entry.id!,
        summary: `Posted ${entry.entryNumber}: ${entry.description} (ETB ${entry.totalDebit.toFixed(2)})`,
      });

      setJeDesc('');
      setJeLines([
        { accountId: '', debit: '', credit: '' },
        { accountId: '', debit: '', credit: '' },
      ]);
      setIsJeOpen(false);
      toast.success(`Posted ${entry.entryNumber}`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to post journal entry');
    }
  };

  const handleReverse = async (entryId: string) => {
    if (!currentUser || !companyId) return;
    try {
      const reversal = await reverseJournalEntry(entryId, currentUser);
      await recordAuditLog({
        companyId,
        actor: currentUser,
        action: 'JOURNAL_REVERSED',
        entityType: 'JOURNAL_ENTRY',
        entityId: entryId,
        summary: `Reversed journal entry via ${reversal.entryNumber}`,
      });
      toast.success(`Created reversing entry ${reversal.entryNumber}`);
    } catch (err: any) {
      toast.error(err?.message || 'Reversal failed');
    }
  };

  const handleExportFinancialPdf = () => {
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text(`ULEE ERP - Trial Balance & Statements`, 14, 18);
    doc.setFontSize(10);
    doc.text(`Company: ${currentCompany?.name || 'All'} | Date: ${new Date().toISOString().slice(0, 10)}`, 14, 25);

    autoTable(doc, {
      startY: 32,
      head: [['Code', 'Account', 'Type', 'Debit (ETB)', 'Credit (ETB)']],
      body: [
        ...statements.trialBalance.rows.map((r) => [r.code, r.name, r.type, formatEtb(r.debit), formatEtb(r.credit)]),
        ['TOTAL', '', '', formatEtb(statements.trialBalance.totalDebit), formatEtb(statements.trialBalance.totalCredit)],
      ],
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });

    setPdfExport(preparePdfExport(doc, 'trial_balance_statements.pdf'));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Accounting & General Ledger</h1>
          <p className="text-muted-foreground">Double-entry Chart of Accounts, Journal Entries, Trial Balance, and Financial Statements.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadCsv(
                'trial_balance.csv',
                ['Code', 'Account', 'Type', 'Debit', 'Credit'],
                statements.trialBalance.rows.map((r) => [r.code, r.name, r.type, r.debit, r.credit])
              )
            }
          >
            <Download className="mr-2 h-4 w-4" /> Trial Balance CSV
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportFinancialPdf}>
            <Download className="mr-2 h-4 w-4" /> Statements PDF
          </Button>

          <Dialog open={isAccOpen} onOpenChange={setIsAccOpen}>
            <DialogTrigger render={<Button variant="outline" size="sm" className="gap-1.5" />}>
              <Plus className="h-4 w-4" /> New Account
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add Ledger Account</DialogTitle>
                <DialogDescription>Extend the company Chart of Accounts.</DialogDescription>
              </DialogHeader>
              <form onSubmit={handleCreateAccount} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label>Account Code</Label>
                    <Input placeholder="e.g. 5300" value={accForm.code} onChange={(e) => setAccForm({ ...accForm, code: e.target.value })} required />
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Type</Label>
                    <select
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={accForm.type}
                      onChange={(e) => setAccForm({ ...accForm, type: e.target.value as any })}
                    >
                      <option value="ASSET">ASSET</option>
                      <option value="LIABILITY">LIABILITY</option>
                      <option value="EQUITY">EQUITY</option>
                      <option value="REVENUE">REVENUE</option>
                      <option value="EXPENSE">EXPENSE</option>
                    </select>
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label>Account Name</Label>
                  <Input placeholder="e.g. Utilities Expense" value={accForm.name} onChange={(e) => setAccForm({ ...accForm, name: e.target.value })} required />
                </div>
                <DialogFooter>
                  <Button type="submit">Create Account</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog open={isJeOpen} onOpenChange={setIsJeOpen}>
            <DialogTrigger render={<Button size="sm" className="gap-1.5" />}>
              <Plus className="h-4 w-4" /> Post Journal Entry
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>New Balanced Journal Entry</DialogTitle>
                <DialogDescription>Total Debits must strictly equal Total Credits before posting.</DialogDescription>
              </DialogHeader>
              <form onSubmit={handlePostJournalEntry} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 grid gap-1.5">
                    <Label>Description</Label>
                    <Input value={jeDesc} onChange={(e) => setJeDesc(e.target.value)} placeholder="e.g. Owner capital injection" required />
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Date</Label>
                    <Input type="date" value={jeDate} onChange={(e) => setJeDate(e.target.value)} required />
                  </div>
                </div>
                <div className="space-y-2">
                  {jeLines.map((line, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                      <select
                        className="col-span-6 h-9 rounded-md border bg-background px-2 text-xs"
                        value={line.accountId}
                        onChange={(e) =>
                          setJeLines((prev) => prev.map((r, i) => (i === idx ? { ...r, accountId: e.target.value } : r)))
                        }
                      >
                        <option value="">Select account...</option>
                        {(accounts || []).map((a) => (
                          <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                        ))}
                      </select>
                      <Input
                        className="col-span-3"
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="Debit"
                        value={line.debit}
                        onChange={(e) =>
                          setJeLines((prev) => prev.map((r, i) => (i === idx ? { ...r, debit: e.target.value, credit: e.target.value ? '' : r.credit } : r)))
                        }
                      />
                      <Input
                        className="col-span-3"
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="Credit"
                        value={line.credit}
                        onChange={(e) =>
                          setJeLines((prev) => prev.map((r, i) => (i === idx ? { ...r, credit: e.target.value, debit: e.target.value ? '' : r.debit } : r)))
                        }
                      />
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setJeLines((prev) => [...prev, { accountId: '', debit: '', credit: '' }])}
                  >
                    + Add Line
                  </Button>
                </div>
                <DialogFooter>
                  <Button type="submit">Post Balanced Entry</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <Tabs defaultValue="coa" className="space-y-4">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="coa">Chart of Accounts ({accounts?.length || 0})</TabsTrigger>
          <TabsTrigger value="journal">Journal Entries ({journalEntries?.length || 0})</TabsTrigger>
          <TabsTrigger value="trial-balance">Trial Balance</TabsTrigger>
          <TabsTrigger value="statements">Financial Statements</TabsTrigger>
        </TabsList>

        <TabsContent value="coa">
          <Card>
            <CardContent className="pt-6 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Code</TableHead>
                    <TableHead>Account Name</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Normal Balance</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(accounts || []).map((a) => (
                    <TableRow key={a.id}>
                      <TableCell className="font-mono text-xs">{a.code}</TableCell>
                      <TableCell className="font-medium">{a.name}</TableCell>
                      <TableCell><Badge variant="outline">{a.type}</Badge></TableCell>
                      <TableCell className="text-xs">{a.normalBalance}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatCurrency(a.balance || 0)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="journal">
          <Card>
            <CardContent className="pt-6 space-y-4">
              {(journalEntries || []).map((je) => (
                <div key={je.id} className="rounded-lg border p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono text-xs font-bold mr-2">{je.entryNumber}</span>
                      <span className="font-medium">{je.description}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">{safeFormatDate(je.date)}</span>
                      <Badge variant={je.status === 'REVERSED' ? 'destructive' : 'secondary'}>{je.status}</Badge>
                      {je.status === 'POSTED' && (
                        <Button size="sm" variant="ghost" onClick={() => handleReverse(je.id!)} className="gap-1 text-xs">
                          <RotateCcw className="h-3.5 w-3.5" /> Reverse
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="text-xs space-y-1 border-t pt-2">
                    {je.lines.map((l, idx) => (
                      <div key={idx} className="grid grid-cols-12">
                        <span className="col-span-6">{l.accountCode} · {l.accountName}</span>
                        <span className="col-span-3 text-right tabular-nums">{l.debit > 0 ? `DR ${formatCurrency(l.debit)}` : ''}</span>
                        <span className="col-span-3 text-right tabular-nums">{l.credit > 0 ? `CR ${formatCurrency(l.credit)}` : ''}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {(!journalEntries || journalEntries.length === 0) && (
                <div className="text-center py-10 text-muted-foreground flex flex-col items-center gap-2">
                  <BookOpen className="h-8 w-8 opacity-40" />
                  <p>No journal entries posted yet. POS sales, purchases, expenses, and payroll post here automatically.</p>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="trial-balance">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Scale className="h-5 w-5" />
                Trial Balance
                <Badge variant={statements.trialBalance.isBalanced ? 'secondary' : 'destructive'}>
                  {statements.trialBalance.isBalanced ? 'Balanced' : 'Out of Balance'}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Code</TableHead>
                    <TableHead>Account</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Debit</TableHead>
                    <TableHead className="text-right">Credit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {statements.trialBalance.rows.map((r) => (
                    <TableRow key={r.accountId}>
                      <TableCell className="font-mono text-xs">{r.code}</TableCell>
                      <TableCell>{r.name}</TableCell>
                      <TableCell className="text-xs">{r.type}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.debit > 0 ? formatCurrency(r.debit) : '-'}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.credit > 0 ? formatCurrency(r.credit) : '-'}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/50 font-bold">
                    <TableCell colSpan={3}>TOTALS</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCurrency(statements.trialBalance.totalDebit)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCurrency(statements.trialBalance.totalCredit)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="statements">
          <div className="grid gap-4 md:grid-cols-3">
            <Card>
              <CardHeader><CardTitle className="text-base">Income Statement (P&amp;L)</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span>Total Revenue</span><span className="tabular-nums font-medium">{formatCurrency(statements.incomeStatement.revenue)}</span></div>
                <div className="flex justify-between"><span>Total Expenses</span><span className="tabular-nums text-destructive">({formatCurrency(statements.incomeStatement.expenses)})</span></div>
                <div className="border-t pt-2 flex justify-between font-bold"><span>Net Income</span><span className="tabular-nums">{formatCurrency(statements.incomeStatement.netIncome)}</span></div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">Balance Sheet</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span>Assets</span><span className="tabular-nums font-medium">{formatCurrency(statements.balanceSheet.assets)}</span></div>
                <div className="flex justify-between"><span>Liabilities</span><span className="tabular-nums">{formatCurrency(statements.balanceSheet.liabilities)}</span></div>
                <div className="flex justify-between"><span>Equity &amp; Earnings</span><span className="tabular-nums">{formatCurrency(statements.balanceSheet.totalEquity)}</span></div>
                <div className="border-t pt-2 flex justify-between font-bold">
                  <span>Liab. + Equity</span>
                  <span className="tabular-nums">{formatCurrency(statements.balanceSheet.liabilitiesAndEquity)}</span>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">Cash Flow Summary</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span>Operating Surplus</span><span className="tabular-nums">{formatCurrency(statements.cashFlow.operatingCash)}</span></div>
                <div className="border-t pt-2 flex justify-between font-bold"><span>Cash &amp; Bank Balance</span><span className="tabular-nums">{formatCurrency(statements.cashFlow.endingCash)}</span></div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
