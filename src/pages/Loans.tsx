import React, { useMemo, useState } from 'react';
import { db, roundEtb, type Loan, type LoanRepayment, type Transaction } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import {
  Plus,
  Search,
  HandCoins,
  CheckCircle2,
  Clock,
  Phone,
  Trash2,
  Download,
  FileSpreadsheet,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/src/components/ui/badge';
import { cn } from '@/src/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/src/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/src/components/ui/select';
import { ScrollArea } from '@/src/components/ui/scroll-area';
import { useTranslation } from '@/src/lib/i18n';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { format } from 'date-fns';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { formatEtb, preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';
import { downloadCsv } from '@/src/lib/csv';

export default function Loans() {
  const { currentCompany, currentUser } = useAuthStore();
  const { formatCurrency } = useTranslation();

  const loans = useLiveQuery(async () => {
    if (!currentUser) return [];
    if (currentUser.role === 'SUPER_ADMIN' && !currentCompany) {
      return db.loans.reverse().toArray();
    }
    return currentCompany ? db.loans.where('companyId').equals(currentCompany.id!).reverse().toArray() : [];
  }, [currentCompany?.id, currentUser?.role]);

  const repayments = useLiveQuery(async () => {
    if (!currentCompany) return [];
    const list = await db.loanRepayments.where('companyId').equals(currentCompany.id!).toArray();
    return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [currentCompany?.id]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'PARTIAL' | 'PAID'>('ALL');
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [repayTarget, setRepayTarget] = useState<Loan | null>(null);
  const [repayAmount, setRepayAmount] = useState('');
  const [repayMethod, setRepayMethod] = useState<'CASH' | 'BANK' | 'MOBILE'>('CASH');
  const [repayNotes, setRepayNotes] = useState('');
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const [formData, setFormData] = useState({
    borrowerName: '',
    phone: '',
    amount: '',
    type: 'GIVEN' as 'GIVEN' | 'TAKEN',
    status: 'PENDING' as 'PENDING' | 'PARTIAL' | 'PAID',
    description: '',
    dueDate: '',
  });

  const filteredLoans = useMemo(
    () =>
      (loans || []).filter((l) => {
        const matchesSearch =
          l.borrowerName.toLowerCase().includes(search.toLowerCase()) ||
          (l.phone || '').includes(search);
        const matchesStatus = statusFilter === 'ALL' || l.status === statusFilter;
        return matchesSearch && matchesStatus;
      }),
    [loans, search, statusFilter]
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentCompany || !currentUser) return;

    const amount = roundEtb(parseFloat(formData.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error('Loan amount must be greater than zero.');
      return;
    }

    try {
      const loanId = crypto.randomUUID();
      const now = new Date();
      const dueDate = formData.dueDate ? new Date(`${formData.dueDate}T00:00:00`) : undefined;
      const loanData: Loan = {
        id: loanId,
        companyId: currentCompany.id!,
        borrowerName: formData.borrowerName.trim(),
        phone: formData.phone.trim() || undefined,
        amount,
        remainingAmount: formData.status === 'PAID' ? 0 : amount,
        type: formData.type,
        status: formData.status,
        description: formData.description.trim() || undefined,
        dueDate,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      await db.loans.add(loanData);
      const syncStatus = await syncWrite({
        companyId: currentCompany.id!,
        collection: 'loans',
        docId: loanId,
        operation: 'CREATE',
        payload: loanData,
      });

      await recordAuditLog({
        companyId: currentCompany.id!,
        actor: currentUser,
        action: 'LOAN_CREATED',
        entityType: 'LOAN',
        entityId: loanId,
        summary: `Recorded ${loanData.type} loan for ${loanData.borrowerName} (ETB ${amount})`,
      });

      toast.success(syncStatus === 'synced' ? 'Loan recorded.' : 'Saved offline — queued for sync.');
      setIsCreateOpen(false);
      setFormData({
        borrowerName: '',
        phone: '',
        amount: '',
        type: 'GIVEN',
        status: 'PENDING',
        description: '',
        dueDate: '',
      });
    } catch {
      toast.error('Failed to record loan');
    }
  };

  const handleRecordRepayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repayTarget || !currentUser) return;
    const amt = roundEtb(parseFloat(repayAmount));
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Enter a valid repayment amount.');
      return;
    }
    if (amt > repayTarget.remainingAmount) {
      toast.error(`Repayment exceeds remaining balance (${formatCurrency(repayTarget.remainingAmount)}).`);
      return;
    }

    const now = new Date();
    const newRemaining = roundEtb(repayTarget.remainingAmount - amt);
    const newStatus: Loan['status'] = newRemaining <= 0 ? 'PAID' : 'PARTIAL';

    const repayment: LoanRepayment = {
      id: crypto.randomUUID(),
      companyId: repayTarget.companyId,
      loanId: repayTarget.id!,
      amount: amt,
      paymentMethod: repayMethod,
      date: now,
      notes: repayNotes.trim() || undefined,
      recordedBy: currentUser.id,
      createdAt: now,
    };

    const tx: Transaction = {
      id: crypto.randomUUID(),
      companyId: repayTarget.companyId,
      type: repayTarget.type === 'GIVEN' ? 'INCOME' : 'EXPENSE',
      category: repayTarget.type === 'GIVEN' ? 'Loan Recovery' : 'Loan Repayment',
      amount: amt,
      description: `${repayTarget.borrowerName} (${repayment.notes || 'Installment'})`,
      date: now,
      approvalStatus: 'APPROVED',
      approvedBy: currentUser.id,
      paymentMethod: repayMethod,
      referenceId: repayTarget.id,
      referenceType: 'LOAN',
      createdBy: currentUser.id,
      createdAt: now,
    };

    await db.transaction('rw', [db.loans, db.loanRepayments, db.transactions], async () => {
      await db.loans.update(repayTarget.id!, {
        remainingAmount: newRemaining,
        status: newStatus,
        updatedAt: now,
        version: (repayTarget.version || 1) + 1,
      });
      await db.loanRepayments.add(repayment);
      await db.transactions.add(tx);
    });

    await syncWrite({
      companyId: repayTarget.companyId,
      collection: 'loans',
      docId: repayTarget.id!,
      operation: 'UPDATE',
      payload: { ...repayTarget, remainingAmount: newRemaining, status: newStatus, updatedAt: now },
    });
    await syncWrite({
      companyId: repayTarget.companyId,
      collection: 'loanRepayments',
      docId: repayment.id!,
      operation: 'CREATE',
      payload: repayment,
    });
    await syncWrite({
      companyId: repayTarget.companyId,
      collection: 'transactions',
      docId: tx.id!,
      operation: 'CREATE',
      payload: tx,
    });

    await recordAuditLog({
      companyId: repayTarget.companyId,
      actor: currentUser,
      action: 'LOAN_REPAYMENT',
      entityType: 'LOAN',
      entityId: repayTarget.id!,
      summary: `Recorded ETB ${amt} repayment on ${repayTarget.borrowerName} (remaining ETB ${newRemaining})`,
    });

    toast.success(`Repayment recorded. Status: ${newStatus}`);
    setRepayTarget(null);
    setRepayAmount('');
    setRepayNotes('');
  };

  const markPaid = async (loan: Loan) => {
    if (!currentUser) return;
    if (loan.remainingAmount > 0) {
      setRepayTarget(loan);
      setRepayAmount(String(loan.remainingAmount));
      return;
    }
    await db.loans.update(loan.id!, { status: 'PAID', remainingAmount: 0, updatedAt: new Date() });
    await syncWrite({
      companyId: loan.companyId,
      collection: 'loans',
      docId: loan.id!,
      operation: 'UPDATE',
      payload: { ...loan, status: 'PAID', remainingAmount: 0 },
    });
    toast.success('Loan marked as PAID');
  };

  const deleteLoan = async (loan: Loan) => {
    if (!currentUser) return;
    if (!confirm(`Delete loan record for "${loan.borrowerName}"?`)) return;
    await db.loans.delete(loan.id!);
    const syncStatus = await syncWrite({
      companyId: loan.companyId,
      collection: 'loans',
      docId: loan.id!,
      operation: 'DELETE',
    });
    await recordAuditLog({
      companyId: loan.companyId,
      actor: currentUser,
      action: 'LOAN_DELETED',
      entityType: 'LOAN',
      entityId: loan.id!,
      summary: `Deleted loan record for ${loan.borrowerName}`,
    });
    toast.success(syncStatus === 'synced' ? 'Loan deleted.' : 'Deletion queued for sync.');
  };

  const handleExportPdf = () => {
    if (!filteredLoans.length) {
      toast.error('No loans to export.');
      return;
    }
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text('Ulee ERP - Loans & Credit Ledger', 14, 20);
    doc.setFontSize(10);
    doc.text(`Generated: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 28);
    autoTable(doc, {
      startY: 36,
      head: [['Borrower', 'Type', 'Principal (ETB)', 'Remaining (ETB)', 'Due Date', 'Status']],
      body: filteredLoans.map((l) => [
        l.borrowerName,
        l.type,
        formatEtb(l.amount),
        formatEtb(l.remainingAmount),
        l.dueDate ? safeFormatDate(l.dueDate, 'yyyy-MM-dd') : 'N/A',
        l.status,
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, `loans_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
  };

  const handleExportCsv = () => {
    if (!filteredLoans.length) {
      toast.error('No loans to export.');
      return;
    }
    downloadCsv(
      `loans_${format(new Date(), 'yyyy-MM-dd')}.csv`,
      ['ID', 'Borrower', 'Phone', 'Type', 'Amount', 'Remaining', 'Status', 'Due Date', 'Description'],
      filteredLoans.map((l) => [
        l.id,
        l.borrowerName,
        l.phone || '',
        l.type,
        l.amount,
        l.remainingAmount,
        l.status,
        l.dueDate ? safeFormatDate(l.dueDate, 'yyyy-MM-dd') : '',
        l.description || '',
      ])
    );
    toast.success('Loans CSV downloaded.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Loans & Credit</h1>
          <p className="text-muted-foreground">Track receivables given, debts taken, partial repayments, and due dates.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleExportCsv} className="gap-2">
            <FileSpreadsheet className="h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" onClick={handleExportPdf} className="gap-2">
            <Download className="h-4 w-4" />
            PDF
          </Button>
          <Button onClick={() => setIsCreateOpen(true)} className="gap-2" disabled={!currentCompany}>
            <Plus className="h-4 w-4" />
            Record Loan
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Total Credit Given</CardDescription>
            <CardTitle className="text-2xl text-emerald-600 tabular-nums">
              {formatCurrency(loans?.filter((l) => l.type === 'GIVEN').reduce((acc, l) => acc + l.amount, 0) || 0)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Total Debt Taken</CardDescription>
            <CardTitle className="text-2xl text-rose-600 tabular-nums">
              {formatCurrency(loans?.filter((l) => l.type === 'TAKEN').reduce((acc, l) => acc + l.amount, 0) || 0)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Outstanding Receivable</CardDescription>
            <CardTitle className="text-2xl text-amber-600 tabular-nums">
              {formatCurrency(
                loans?.filter((l) => l.type === 'GIVEN' && l.status !== 'PAID').reduce((acc, l) => acc + l.remainingAmount, 0) || 0
              )}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Outstanding Payable</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatCurrency(
                loans?.filter((l) => l.type === 'TAKEN' && l.status !== 'PAID').reduce((acc, l) => acc + l.remainingAmount, 0) || 0
              )}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <CardTitle>Loan Ledger</CardTitle>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search borrower or phone..."
                  className="pl-9"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <Select value={statusFilter} onValueChange={(v: any) => setStatusFilter(v)}>
                <SelectTrigger className="w-full sm:w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Status</SelectItem>
                  <SelectItem value="PENDING">Pending</SelectItem>
                  <SelectItem value="PARTIAL">Partial</SelectItem>
                  <SelectItem value="PAID">Paid</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <ScrollArea className="h-[460px]">
            <div className="space-y-3">
              {filteredLoans.map((loan) => {
                const isOverdue =
                  loan.status !== 'PAID' && loan.dueDate && new Date(loan.dueDate) < new Date();
                const loanReps = repayments?.filter((r) => r.loanId === loan.id) || [];
                return (
                  <div
                    key={loan.id}
                    className={cn(
                      'flex flex-col md:flex-row md:items-center justify-between p-4 border rounded-xl gap-4',
                      isOverdue && 'border-amber-400/60 bg-amber-50/30 dark:bg-amber-950/10'
                    )}
                  >
                    <div className="flex gap-3">
                      <div
                        className={cn(
                          'h-11 w-11 rounded-full flex items-center justify-center shrink-0',
                          loan.type === 'GIVEN'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-rose-100 text-rose-700'
                        )}
                      >
                        <HandCoins className="h-5 w-5" />
                      </div>
                      <div className="space-y-1">
                        <h3 className="font-semibold flex flex-wrap items-center gap-2">
                          <span>{loan.borrowerName}</span>
                          <Badge variant={loan.type === 'GIVEN' ? 'secondary' : 'destructive'} className="text-[10px]">
                            {loan.type === 'GIVEN' ? 'RECEIVABLE' : 'PAYABLE'}
                          </Badge>
                          {isOverdue && (
                            <Badge variant="destructive" className="text-[10px]">
                              OVERDUE
                            </Badge>
                          )}
                        </h3>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Phone className="h-3 w-3" /> {loan.phone || 'N/A'}
                          </span>
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3" /> Due:{' '}
                            {loan.dueDate ? safeFormatDate(loan.dueDate, 'yyyy-MM-dd') : 'No due date'}
                          </span>
                          {loanReps.length > 0 && (
                            <span>{loanReps.length} repayment(s)</span>
                          )}
                        </div>
                        {loan.description && (
                          <p className="text-xs text-muted-foreground italic">{loan.description}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between md:justify-end gap-5">
                      <div className="text-right tabular-nums">
                        <p className="text-base font-bold">{formatCurrency(loan.amount)}</p>
                        <p className="text-xs text-muted-foreground">
                          Remaining: <span className="font-semibold text-foreground">{formatCurrency(loan.remainingAmount)}</span>
                        </p>
                        <Badge
                          variant={loan.status === 'PAID' ? 'default' : loan.status === 'PARTIAL' ? 'secondary' : 'outline'}
                          className="mt-1 text-[10px]"
                        >
                          {loan.status}
                        </Badge>
                      </div>

                      <div className="flex gap-1">
                        {loan.status !== 'PAID' && (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              title="Record Partial / Full Payment"
                              onClick={() => {
                                setRepayTarget(loan);
                                setRepayAmount('');
                              }}
                            >
                              <Wallet className="h-4 w-4 text-primary" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              title="Pay Remaining & Mark Paid"
                              onClick={() => markPaid(loan)}
                            >
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            </Button>
                          </>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => deleteLoan(loan)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {filteredLoans.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                  <HandCoins className="h-10 w-10 mb-3 opacity-20" />
                  <p className="text-sm">No loan records found.</p>
                </div>
              )}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>

      {/* Create Loan Dialog */}
      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Record Loan</DialogTitle>
            <DialogDescription>Enter credit given or debt taken details.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2 sm:col-span-2">
                <Label htmlFor="borrowerName">Borrower / Lender Name</Label>
                <Input
                  id="borrowerName"
                  value={formData.borrowerName}
                  onChange={(e) => setFormData({ ...formData, borrowerName: e.target.value })}
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="phone">Phone</Label>
                <Input
                  id="phone"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  placeholder="+251..."
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="amount">Amount (ETB)</Label>
                <Input
                  id="amount"
                  type="number"
                  step="0.01"
                  min={0.01}
                  value={formData.amount}
                  onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="type">Type</Label>
                <Select value={formData.type} onValueChange={(val: any) => setFormData({ ...formData, type: val })}>
                  <SelectTrigger id="type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GIVEN">Credit Given (Receivable)</SelectItem>
                    <SelectItem value="TAKEN">Debt Taken (Payable)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="dueDate">Due Date</Label>
                <Input
                  id="dueDate"
                  type="date"
                  value={formData.dueDate}
                  onChange={(e) => setFormData({ ...formData, dueDate: e.target.value })}
                />
              </div>
              <div className="grid gap-2 sm:col-span-2">
                <Label htmlFor="description">Notes</Label>
                <Input
                  id="description"
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">Save Record</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Partial Repayment Dialog */}
      <Dialog open={Boolean(repayTarget)} onOpenChange={(o) => !o && setRepayTarget(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <form onSubmit={handleRecordRepayment}>
            <DialogHeader>
              <DialogTitle>Record Repayment: {repayTarget?.borrowerName}</DialogTitle>
              <DialogDescription>
                Remaining balance: {formatCurrency(repayTarget?.remainingAmount || 0)}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label htmlFor="repayAmount">Payment Amount (ETB)</Label>
                <Input
                  id="repayAmount"
                  type="number"
                  step="0.01"
                  min={0.01}
                  max={repayTarget?.remainingAmount}
                  value={repayAmount}
                  onChange={(e) => setRepayAmount(e.target.value)}
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="repayMethod">Payment Method</Label>
                <Select value={repayMethod} onValueChange={(v: any) => setRepayMethod(v)}>
                  <SelectTrigger id="repayMethod">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CASH">Cash</SelectItem>
                    <SelectItem value="BANK">Bank Transfer</SelectItem>
                    <SelectItem value="MOBILE">Mobile Money</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="repayNotes">Reference / Notes</Label>
                <Input
                  id="repayNotes"
                  value={repayNotes}
                  onChange={(e) => setRepayNotes(e.target.value)}
                  placeholder="Optional receipt ref"
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRepayTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Record Payment</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
