import React, { useMemo, useState } from 'react';
import { db, roundEtb, type Transaction } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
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
import { Button } from '@/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/src/components/ui/select';
import { Badge } from '@/src/components/ui/badge';
import {
  Plus,
  Search,
  Trash2,
  ArrowDownCircle,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useTranslation } from '@/src/lib/i18n';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { formatEtb, preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';
import { downloadCsv } from '@/src/lib/csv';
import { syncWrite } from '@/src/lib/syncQueue';
import { ensureDefaultAccounts, postJournalEntry } from '@/src/lib/accounting';
import { recordAuditLog } from '@/src/lib/audit';

export default function Expenses() {
  const { currentCompany, currentUser } = useAuthStore();
  const { formatCurrency } = useTranslation();
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const canApprove =
    isSuperAdmin || currentUser?.role === 'COMPANY_ADMIN' || currentUser?.role === 'MANAGER';

  const expenses = useLiveQuery(async () => {
    if (currentCompany) {
      const list = await db.transactions
        .where('companyId')
        .equals(currentCompany.id!)
        .and((tx) => tx.type === 'EXPENSE')
        .toArray();
      return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }
    if (isSuperAdmin) {
      const list = await db.transactions.where('type').equals('EXPENSE').toArray();
      return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }
    return [];
  }, [currentCompany?.id, isSuperAdmin]);

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const filteredExpenses = useMemo(() => {
    return (expenses || []).filter((e) => {
      const matchesSearch =
        e.category.toLowerCase().includes(search.toLowerCase()) ||
        (e.description || '').toLowerCase().includes(search.toLowerCase());
      const matchesCat = categoryFilter === 'ALL' || e.category === categoryFilter;
      return matchesSearch && matchesCat;
    });
  }, [expenses, search, categoryFilter]);

  const postExpenseJournal = async (tx: Transaction) => {
    try {
      const accounts = await ensureDefaultAccounts(tx.companyId);
      const expAcc = accounts.find((a) => a.code === '5100');
      const payAcc = accounts.find((a) => a.code === (tx.paymentMethod === 'CASH' ? '1000' : '1010'));
      if (expAcc && payAcc) {
        await postJournalEntry({
          companyId: tx.companyId,
          description: `Expense (${tx.category}): ${tx.description || ''}`.trim(),
          date: new Date(tx.date),
          referenceId: tx.id,
          referenceType: 'EXPENSE',
          actorId: currentUser?.id || 'system',
          lines: [
            { accountId: expAcc.id!, accountCode: expAcc.code, accountName: expAcc.name, debit: tx.amount, credit: 0 },
            { accountId: payAcc.id!, accountCode: payAcc.code, accountName: payAcc.name, debit: 0, credit: tx.amount },
          ],
        });
      }
    } catch (err) {
      console.warn('Expense accounting post warning:', err);
    }
  };

  const handleDownloadPDF = () => {
    if (!filteredExpenses.length) {
      toast.error('No expenses to download.');
      return;
    }

    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text('Ulee ERP - Expenses Report', 14, 20);
    doc.setFontSize(10);
    doc.text(`Generated on: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 28);
    if (currentCompany?.name) doc.text(`Company: ${currentCompany.name}`, 14, 34);

    autoTable(doc, {
      startY: 40,
      head: [['Date', 'Category', 'Description', 'Method', 'Approval', 'Amount (ETB)']],
      body: filteredExpenses.map((e) => [
        safeFormatDate(e.date, 'yyyy-MM-dd'),
        e.category || '-',
        e.description || '-',
        e.paymentMethod || 'CASH',
        e.approvalStatus || 'APPROVED',
        formatEtb(e.amount),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59] },
      styles: { fontSize: 8.5 },
    });

    setPdfExport(preparePdfExport(doc, `expenses_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
    toast.success('Expenses PDF ready.');
  };

  const handleDownloadCSV = () => {
    if (!filteredExpenses.length) {
      toast.error('No expenses to export.');
      return;
    }
    downloadCsv(
      `expenses_${format(new Date(), 'yyyy-MM-dd')}.csv`,
      ['ID', 'Date', 'Category', 'Description', 'Payment Method', 'Status', 'Amount (ETB)'],
      filteredExpenses.map((e) => [
        e.id,
        safeFormatDate(e.date, 'yyyy-MM-dd'),
        e.category,
        e.description || '',
        e.paymentMethod || 'CASH',
        e.approvalStatus || 'APPROVED',
        e.amount,
      ])
    );
    toast.success('Expenses CSV downloaded.');
  };

  const handleAddExpense = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting || !currentCompany || !currentUser) return;

    const formData = new FormData(e.currentTarget);
    const amount = roundEtb(parseFloat(formData.get('amount') as string));
    const category = formData.get('category') as string;
    const description = (formData.get('description') as string)?.trim() || undefined;
    const paymentMethod = (formData.get('paymentMethod') as 'CASH' | 'BANK' | 'MOBILE') || 'CASH';
    const date = new Date(`${formData.get('date') as string}T12:00:00`);

    if (!Number.isFinite(amount) || amount <= 0 || !category) {
      toast.error('Valid positive amount and category are required.');
      return;
    }

    setIsSubmitting(true);
    try {
      const txId = crypto.randomUUID();
      const approvalStatus: Transaction['approvalStatus'] = canApprove ? 'APPROVED' : 'PENDING';
      const txData: Transaction = {
        id: txId,
        companyId: currentCompany.id!,
        type: 'EXPENSE',
        amount,
        category,
        description,
        paymentMethod,
        date,
        approvalStatus,
        approvedBy: canApprove ? currentUser.id : undefined,
        referenceType: 'OTHER',
        createdBy: currentUser.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      await db.transactions.add(txData);
      const syncStatus = await syncWrite({
        companyId: currentCompany.id!,
        collection: 'transactions',
        docId: txId,
        operation: 'CREATE',
        payload: txData,
      });

      if (approvalStatus === 'APPROVED') {
        await postExpenseJournal(txData);
      }

      await recordAuditLog({
        companyId: currentCompany.id!,
        actor: currentUser,
        action: 'EXPENSE_RECORDED',
        entityType: 'TRANSACTION',
        entityId: txId,
        summary: `Recorded ${category} expense ETB ${amount} (${approvalStatus})`,
      });

      toast.success(syncStatus === 'synced' ? 'Expense recorded.' : 'Saved offline — queued for sync.');
      setIsAddOpen(false);
    } catch {
      toast.error('Failed to add expense');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApproval = async (tx: Transaction, nextStatus: 'APPROVED' | 'REJECTED') => {
    if (!currentUser || !canApprove) return;
    await db.transactions.update(tx.id!, {
      approvalStatus: nextStatus,
      approvedBy: currentUser.id,
      updatedAt: new Date(),
    });
    await syncWrite({
      companyId: tx.companyId,
      collection: 'transactions',
      docId: tx.id!,
      operation: 'UPDATE',
      payload: { ...tx, approvalStatus: nextStatus, approvedBy: currentUser.id },
    });
    if (nextStatus === 'APPROVED') {
      await postExpenseJournal({ ...tx, approvalStatus: 'APPROVED' });
    }
    await recordAuditLog({
      companyId: tx.companyId,
      actor: currentUser,
      action: `EXPENSE_${nextStatus}`,
      entityType: 'TRANSACTION',
      entityId: tx.id!,
      summary: `${nextStatus} expense ${tx.category} (ETB ${tx.amount})`,
    });
    toast.success(`Expense ${nextStatus.toLowerCase()}.`);
  };

  const handleDelete = async (tx: Transaction) => {
    if (!currentUser) return;
    if (!confirm('Delete this expense record?')) return;
    await db.transactions.delete(tx.id!);
    const syncStatus = await syncWrite({
      companyId: tx.companyId,
      collection: 'transactions',
      docId: tx.id!,
      operation: 'DELETE',
    });
    await recordAuditLog({
      companyId: tx.companyId,
      actor: currentUser,
      action: 'EXPENSE_DELETED',
      entityType: 'TRANSACTION',
      entityId: tx.id!,
      summary: `Deleted expense ${tx.category} (ETB ${tx.amount})`,
    });
    toast.success(syncStatus === 'synced' ? 'Expense deleted.' : 'Deletion queued for sync.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Expenses</h1>
          <p className="text-muted-foreground">Track expenditures, approval workflow, and accounting entries.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={handleDownloadCSV} className="gap-2">
            <FileSpreadsheet className="h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" onClick={handleDownloadPDF} className="gap-2">
            <Download className="h-4 w-4" />
            PDF
          </Button>
          <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
            <DialogTrigger render={<Button disabled={!currentCompany} />}>
              <Plus className="mr-2 h-4 w-4" />
              Add Expense
            </DialogTrigger>
            <DialogContent className="sm:max-w-[440px]">
              <form onSubmit={handleAddExpense}>
                <DialogHeader>
                  <DialogTitle>Record Expense</DialogTitle>
                  <DialogDescription>
                    {canApprove ? 'Will be approved and posted to expenses.' : 'Will be submitted for manager approval.'}
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid gap-2">
                    <Label htmlFor="category">Category</Label>
                    <Select name="category" defaultValue="General">
                      <SelectTrigger>
                        <SelectValue placeholder="Select category" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Rent">Rent</SelectItem>
                        <SelectItem value="Utilities">Utilities</SelectItem>
                        <SelectItem value="Salary">Salary</SelectItem>
                        <SelectItem value="Purchase">Purchase</SelectItem>
                        <SelectItem value="Marketing">Marketing</SelectItem>
                        <SelectItem value="Transport">Transport</SelectItem>
                        <SelectItem value="General">General</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="grid gap-2">
                      <Label htmlFor="amount">Amount (ETB)</Label>
                      <Input id="amount" name="amount" type="number" step="0.01" min={0.01} required />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="paymentMethod">Method</Label>
                      <Select name="paymentMethod" defaultValue="CASH">
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="CASH">Cash</SelectItem>
                          <SelectItem value="BANK">Bank</SelectItem>
                          <SelectItem value="MOBILE">Mobile</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="date">Date</Label>
                    <Input id="date" name="date" type="date" defaultValue={format(new Date(), 'yyyy-MM-dd')} required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="description">Description</Label>
                    <Input id="description" name="description" placeholder="e.g., Monthly electricity bill" />
                  </div>
                </div>
                <DialogFooter>
                  <Button type="submit" disabled={isSubmitting}>
                    {isSubmitting ? 'Saving...' : 'Save Expense'}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Total Filtered Expenses</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive tabular-nums">
              {formatCurrency(filteredExpenses.filter((e) => e.approvalStatus !== 'REJECTED').reduce((acc, e) => acc + e.amount, 0))}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">This Month</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {formatCurrency(
                (expenses || [])
                  .filter((e) => {
                    const d = new Date(e.date);
                    const now = new Date();
                    return e.approvalStatus !== 'REJECTED' && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
                  })
                  .reduce((acc, e) => acc + e.amount, 0)
              )}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Pending Approval</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-amber-600 tabular-nums">
              {(expenses || []).filter((e) => e.approvalStatus === 'PENDING').length}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search by category or description..."
                className="pl-10"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select value={categoryFilter} onValueChange={(v) => setCategoryFilter(v || 'ALL')}>
              <SelectTrigger className="w-full sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Categories</SelectItem>
                <SelectItem value="Rent">Rent</SelectItem>
                <SelectItem value="Utilities">Utilities</SelectItem>
                <SelectItem value="Salary">Salary</SelectItem>
                <SelectItem value="Purchase">Purchase</SelectItem>
                <SelectItem value="Marketing">Marketing</SelectItem>
                <SelectItem value="Transport">Transport</SelectItem>
                <SelectItem value="General">General</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredExpenses.length > 0 ? (
                filteredExpenses.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2">
                        <ArrowDownCircle className="h-4 w-4 text-destructive" />
                        <span>{e.category}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">{e.description || '-'}</TableCell>
                    <TableCell className="text-xs tabular-nums">{safeFormatDate(e.date, 'MMM dd, yyyy')}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          e.approvalStatus === 'REJECTED'
                            ? 'destructive'
                            : e.approvalStatus === 'PENDING'
                            ? 'secondary'
                            : 'outline'
                        }
                        className="text-[10px]"
                      >
                        {e.approvalStatus || 'APPROVED'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-bold text-destructive tabular-nums">
                      -{formatCurrency(e.amount)}
                    </TableCell>
                    <TableCell className="text-right">
                      {canApprove && e.approvalStatus === 'PENDING' && (
                        <>
                          <Button size="icon" variant="ghost" title="Approve" onClick={() => handleApproval(e, 'APPROVED')}>
                            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          </Button>
                          <Button size="icon" variant="ghost" title="Reject" onClick={() => handleApproval(e, 'REJECTED')}>
                            <XCircle className="h-4 w-4 text-amber-600" />
                          </Button>
                        </>
                      )}
                      {canApprove && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-destructive hover:text-destructive"
                          onClick={() => handleDelete(e)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                    No expense records found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
