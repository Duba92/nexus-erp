import React, { useState } from 'react';
import { db, roundEtb, type PayrollRun, type Payslip } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';
import { ensureDefaultAccounts, postJournalEntry } from '@/src/lib/accounting';
import { formatEtb, preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { useTranslation } from '@/src/lib/i18n';
import { toast } from 'sonner';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  Card,
  CardContent,
  CardDescription,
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
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import { Badge } from '@/src/components/ui/badge';
import { Plus, CheckCircle2, FileText, Banknote } from 'lucide-react';

export function computeEthiopianIncomeTax(grossSalary: number): number {
  const g = Math.max(0, grossSalary);
  if (g <= 600) return 0;
  if (g <= 1650) return roundEtb(g * 0.1 - 60);
  if (g <= 3200) return roundEtb(g * 0.15 - 142.5);
  if (g <= 5250) return roundEtb(g * 0.2 - 302.5);
  if (g <= 7800) return roundEtb(g * 0.25 - 565);
  if (g <= 10900) return roundEtb(g * 0.3 - 955);
  return roundEtb(g * 0.35 - 1500);
}

export default function Payroll() {
  const { currentCompany, currentUser } = useAuthStore();
  const { formatCurrency } = useTranslation();
  const companyId = currentCompany?.id;
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';

  const [periodLabel, setPeriodLabel] = useState(() => new Date().toISOString().slice(0, 7));
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const employees = useLiveQuery(() => {
    if (companyId) return db.users.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.users.toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const payrollRuns = useLiveQuery(() => {
    if (companyId) return db.payrollRuns.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.payrollRuns.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const payslips = useLiveQuery(() => {
    if (selectedRunId) return db.payslips.where('payrollRunId').equals(selectedRunId).toArray();
    if (companyId) return db.payslips.where('companyId').equals(companyId).reverse().toArray();
    return [];
  }, [companyId, selectedRunId]);

  const handleGenerateRun = async () => {
    if (!companyId || !currentUser) return toast.error('Select a company first.');
    const activeStaff = (employees || []).filter((u) => u.status !== 'SUSPENDED' && (u.salary || 0) > 0);
    if (!activeStaff.length) {
      return toast.error('No active employees with configured salaries found.');
    }

    const now = new Date();
    const runId = crypto.randomUUID();
    const start = new Date(`${periodLabel}-01T00:00:00`);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;

    const generatedSlips: Payslip[] = activeStaff.map((emp) => {
      const baseSalary = roundEtb(emp.salary || 0);
      const allowances = 0;
      const incomeTax = computeEthiopianIncomeTax(baseSalary);
      const pension = roundEtb(baseSalary * 0.07);
      const deductions = roundEtb(incomeTax + pension);
      const netPay = roundEtb(Math.max(0, baseSalary + allowances - deductions));

      totalGross = roundEtb(totalGross + baseSalary);
      totalDeductions = roundEtb(totalDeductions + deductions);
      totalNet = roundEtb(totalNet + netPay);

      return {
        id: crypto.randomUUID(),
        companyId,
        payrollRunId: runId,
        employeeId: emp.id!,
        employeeName: emp.fullName,
        baseSalary,
        allowances,
        deductions: 0,
        incomeTax,
        pension,
        netPay,
        status: 'PENDING',
        createdAt: now,
      };
    });

    const run: PayrollRun = {
      id: runId,
      companyId,
      periodLabel,
      periodStart: Number.isNaN(start.getTime()) ? now : start,
      periodEnd: Number.isNaN(end.getTime()) ? now : end,
      totalGross,
      totalDeductions,
      totalNet,
      status: 'DRAFT',
      employeeCount: generatedSlips.length,
      createdBy: currentUser.id!,
      createdAt: now,
      updatedAt: now,
    };

    await db.payrollRuns.put(run);
    await db.payslips.bulkPut(generatedSlips);
    await syncWrite({ companyId, collection: 'payrollRuns', docId: runId, operation: 'CREATE', payload: run });
    for (const slip of generatedSlips) {
      await syncWrite({ companyId, collection: 'payslips', docId: slip.id!, operation: 'CREATE', payload: slip });
    }

    await recordAuditLog({
      companyId,
      actor: currentUser,
      action: 'PAYROLL_RUN_GENERATED',
      entityType: 'PAYROLL_RUN',
      entityId: runId,
      summary: `Generated payroll for ${periodLabel} (${generatedSlips.length} employees, Net ETB ${totalNet.toFixed(2)})`,
    });

    setSelectedRunId(runId);
    toast.success(`Payroll run for ${periodLabel} created`);
  };

  const handlePayRun = async (run: PayrollRun) => {
    if (!currentUser || run.status === 'PAID') return;
    const now = new Date();
    const runSlips = await db.payslips.where('payrollRunId').equals(run.id!).toArray();

    await db.payrollRuns.update(run.id!, { status: 'PAID', paidAt: now, updatedAt: now });
    await syncWrite({ companyId: run.companyId, collection: 'payrollRuns', docId: run.id!, operation: 'UPDATE', payload: { status: 'PAID', paidAt: now } });

    for (const slip of runSlips) {
      await db.payslips.update(slip.id!, { status: 'PAID', paidAt: now });
      await syncWrite({ companyId: run.companyId, collection: 'payslips', docId: slip.id!, operation: 'UPDATE', payload: { status: 'PAID', paidAt: now } });
    }

    const txId = crypto.randomUUID();
    const tx = {
      id: txId,
      companyId: run.companyId,
      type: 'EXPENSE' as const,
      category: 'Payroll',
      amount: run.totalGross,
      description: `Payroll Run ${run.periodLabel} (${run.employeeCount} employees)`,
      date: now,
      approvalStatus: 'APPROVED' as const,
      approvedBy: currentUser.id,
      paymentMethod: 'BANK' as const,
      referenceId: run.id,
      referenceType: 'PAYROLL' as const,
      createdBy: currentUser.id,
      createdAt: now,
    };
    await db.transactions.put(tx);
    await syncWrite({ companyId: run.companyId, collection: 'transactions', docId: txId, operation: 'CREATE', payload: tx });

    try {
      const accounts = await ensureDefaultAccounts(run.companyId);
      const payrollExp = accounts.find((a) => a.code === '5200');
      const bankAcc = accounts.find((a) => a.code === '1010');
      const statPayable = accounts.find((a) => a.code === '2200');
      if (payrollExp && bankAcc && statPayable) {
        const jLines = [
          { accountId: payrollExp.id!, accountCode: payrollExp.code, accountName: payrollExp.name, debit: run.totalGross, credit: 0 },
          { accountId: bankAcc.id!, accountCode: bankAcc.code, accountName: bankAcc.name, debit: 0, credit: run.totalNet },
        ];
        if (run.totalDeductions > 0) {
          jLines.push({
            accountId: statPayable.id!,
            accountCode: statPayable.code,
            accountName: statPayable.name,
            debit: 0,
            credit: run.totalDeductions,
          });
        }
        await postJournalEntry({
          companyId: run.companyId,
          description: `Payroll disbursement ${run.periodLabel}`,
          date: now,
          referenceId: run.id,
          referenceType: 'PAYROLL',
          lines: jLines,
          actorId: currentUser.id!,
        });
      }
    } catch (err) {
      console.warn('Payroll accounting post warning:', err);
    }

    await recordAuditLog({
      companyId: run.companyId,
      actor: currentUser,
      action: 'PAYROLL_PAID',
      entityType: 'PAYROLL_RUN',
      entityId: run.id!,
      summary: `Marked payroll ${run.periodLabel} PAID (Gross ETB ${run.totalGross.toFixed(2)}, Net ETB ${run.totalNet.toFixed(2)})`,
    });
    toast.success('Payroll disbursed and posted to accounting');
  };

  const handleExportPayslipPdf = (slip: Payslip) => {
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text(`${currentCompany?.name || 'ULEE ERP'} - Employee Payslip`, 14, 20);
    doc.setFontSize(10);
    doc.text(`Employee: ${slip.employeeName}`, 14, 28);
    doc.text(`Status: ${slip.status} · Generated: ${safeFormatDate(slip.createdAt)}`, 14, 34);

    autoTable(doc, {
      startY: 42,
      head: [['Pay Component', 'Amount (ETB)']],
      body: [
        ['Base Salary', formatEtb(slip.baseSalary)],
        ['Allowances', formatEtb(slip.allowances)],
        ['Income Tax (ET)', `-${formatEtb(slip.incomeTax)}`],
        ['Employee Pension (7%)', `-${formatEtb(slip.pension)}`],
        ['Other Deductions', `-${formatEtb(slip.deductions)}`],
        ['Net Take-Home Pay', formatEtb(slip.netPay)],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right' } },
    });

    setPdfExport(preparePdfExport(doc, `payslip_${slip.employeeName.replace(/\s+/g, '_')}.pdf`));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Payroll Management</h1>
          <p className="text-muted-foreground">Run monthly salary calculations with tax &amp; pension deductions, payslip PDFs, and ledger posting.</p>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="pay-period" className="text-xs text-muted-foreground">Period</Label>
          <Input id="pay-period" type="month" value={periodLabel} onChange={(e) => setPeriodLabel(e.target.value)} className="w-40" />
          <Button onClick={handleGenerateRun} className="gap-1.5">
            <Plus className="h-4 w-4" /> Generate Run
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Payroll Runs</CardTitle>
          <CardDescription>Click a run to inspect payslips, or disburse to post Expense and Ledger entries.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead>Staff</TableHead>
                <TableHead className="text-right">Gross</TableHead>
                <TableHead className="text-right">Tax &amp; Pension</TableHead>
                <TableHead className="text-right">Net Pay</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(payrollRuns || []).map((run) => (
                <TableRow
                  key={run.id}
                  className={selectedRunId === run.id ? 'bg-muted/40' : undefined}
                  onClick={() => setSelectedRunId(run.id!)}
                >
                  <TableCell className="font-mono font-medium">{run.periodLabel}</TableCell>
                  <TableCell>{run.employeeCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(run.totalGross)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{formatCurrency(run.totalDeductions)}</TableCell>
                  <TableCell className="text-right tabular-nums font-bold">{formatCurrency(run.totalNet)}</TableCell>
                  <TableCell>
                    <Badge variant={run.status === 'PAID' ? 'secondary' : 'outline'}>{run.status}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {run.status !== 'PAID' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePayRun(run);
                        }}
                        className="gap-1"
                      >
                        <Banknote className="h-3.5 w-3.5" /> Pay &amp; Post
                      </Button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Paid
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {(!payrollRuns || payrollRuns.length === 0) && (
                <TableRow><TableCell colSpan={7} className="text-center h-20 text-muted-foreground">No payroll runs generated yet.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Employee Payslips</CardTitle>
          <CardDescription>{selectedRunId ? 'Payslips for selected run' : 'All recent employee payslips'}</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead className="text-right">Base Salary</TableHead>
                <TableHead className="text-right">Income Tax</TableHead>
                <TableHead className="text-right">Pension (7%)</TableHead>
                <TableHead className="text-right">Net Pay</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Payslip PDF</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(payslips || []).map((slip) => (
                <TableRow key={slip.id}>
                  <TableCell className="font-medium">{slip.employeeName}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(slip.baseSalary)}</TableCell>
                  <TableCell className="text-right tabular-nums text-destructive">{formatCurrency(slip.incomeTax)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{formatCurrency(slip.pension)}</TableCell>
                  <TableCell className="text-right tabular-nums font-bold">{formatCurrency(slip.netPay)}</TableCell>
                  <TableCell><Badge variant={slip.status === 'PAID' ? 'secondary' : 'outline'}>{slip.status}</Badge></TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => handleExportPayslipPdf(slip)} className="gap-1">
                      <FileText className="h-3.5 w-3.5" /> PDF
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
