import { useMemo, useState } from 'react';
import { db, roundEtb, type Product } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { FileText, Download, Printer, PieChart, TrendingUp, Package, Users, ShoppingBag } from 'lucide-react';
import { Badge } from '@/src/components/ui/badge';
import { format } from 'date-fns';
import { cn } from '@/src/lib/utils';
import { toast } from 'sonner';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

import { useTranslation } from '@/src/lib/i18n';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { formatEtb, preparePdfExport, safeDate, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';
import { downloadCsv } from '@/src/lib/csv';
import { computeFinancialStatements } from '@/src/lib/accounting';

export default function Reports() {
  const { currentCompany, currentUser } = useAuthStore();
  const { t, formatCurrency } = useTranslation();
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const companyId = currentCompany?.id;
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const sales = useLiveQuery(() => {
    if (companyId) return db.sales.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.sales.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const saleItems = useLiveQuery(() => {
    if (companyId) return db.saleItems.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.saleItems.toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const products = useLiveQuery(() => {
    if (companyId) return db.products.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.products.toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const purchases = useLiveQuery(() => {
    if (companyId) return db.purchases.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.purchases.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const transactions = useLiveQuery(() => {
    if (companyId) return db.transactions.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.transactions.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const employees = useLiveQuery(() => {
    if (companyId) return db.users.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.users.toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const payslips = useLiveQuery(() => {
    if (companyId) return db.payslips.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.payslips.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const accounts = useLiveQuery(() => {
    if (companyId) return db.accounts.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.accounts.toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const journalEntries = useLiveQuery(() => {
    if (companyId) return db.journalEntries.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.journalEntries.toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const inRange = (val: unknown) => {
    const d = safeDate(val);
    if (!d) return true;
    if (dateFrom) {
      const start = new Date(dateFrom);
      start.setHours(0, 0, 0, 0);
      if (d < start) return false;
    }
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      if (d > end) return false;
    }
    return true;
  };

  const filteredSales = useMemo(() => (sales || []).filter((s) => inRange(s.date)), [sales, dateFrom, dateTo]);
  const activeSales = useMemo(() => filteredSales.filter((s) => s.paymentStatus !== 'VOIDED'), [filteredSales]);
  const filteredPurchases = useMemo(() => (purchases || []).filter((p) => inRange(p.date)), [purchases, dateFrom, dateTo]);
  const filteredExpenses = useMemo(
    () =>
      (transactions || []).filter(
        (tx) => tx.type === 'EXPENSE' && tx.approvalStatus !== 'REJECTED' && tx.approvalStatus !== 'PENDING' && inRange(tx.date)
      ),
    [transactions, dateFrom, dateTo]
  );

  const totalSalesRevenue = useMemo(
    () => roundEtb(activeSales.reduce((acc, s) => acc + s.total, 0)),
    [activeSales]
  );

  const totalExpenses = useMemo(
    () => roundEtb(filteredExpenses.reduce((acc, tx) => acc + tx.amount, 0)),
    [filteredExpenses]
  );

  const grossProfit = useMemo(() => {
    const activeSaleIds = new Set(activeSales.map((s) => s.id));
    const prodMap = new Map<string, Product>((products || []).map((p) => [p.id!, p]));
    return roundEtb(
      (saleItems || [])
        .filter((item) => activeSaleIds.has(item.saleId))
        .reduce((acc, item) => {
          const cost = item.costPrice ?? prodMap.get(item.productId)?.costPrice ?? 0;
          return acc + (item.totalPrice - cost * item.quantity);
        }, 0)
    );
  }, [activeSales, saleItems, products]);

  const netProfit = roundEtb(totalSalesRevenue - totalExpenses);
  const inventoryCostValue = roundEtb((products || []).reduce((acc, p) => acc + p.quantity * p.costPrice, 0));
  const inventoryRetailValue = roundEtb((products || []).reduce((acc, p) => acc + p.quantity * p.sellingPrice, 0));

  const statements = useMemo(
    () => computeFinancialStatements(accounts || [], journalEntries || []),
    [accounts, journalEntries]
  );

  const createPdfHeader = (doc: jsPDF, title: string) => {
    doc.setFontSize(17);
    doc.text(`ULEE ERP - ${title}`, 14, 20);
    doc.setFontSize(10);
    doc.text(`Generated: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 27);
    if (currentCompany?.name) doc.text(`Company: ${currentCompany.name}`, 14, 33);
    if (dateFrom || dateTo) doc.text(`Period: ${dateFrom || 'Start'} to ${dateTo || 'Present'}`, 14, 39);
    return dateFrom || dateTo ? 45 : 39;
  };

  const handleExportSummaryPDF = () => {
    const doc = new jsPDF();
    const startY = createPdfHeader(doc, 'Financial Summary Report');
    autoTable(doc, {
      startY,
      head: [['Financial Metric', 'Amount (ETB)']],
      body: [
        ['Active Sales Revenue', formatEtb(totalSalesRevenue)],
        ['Gross Profit (Revenue - COGS)', formatEtb(grossProfit)],
        ['Approved Expenses & Reversals', formatEtb(totalExpenses)],
        ['Net Operating Surplus', formatEtb(netProfit)],
        ['Inventory Cost Valuation', formatEtb(inventoryCostValue)],
        ['Inventory Retail Valuation', formatEtb(inventoryRetailValue)],
        ['Ledger Total Assets', formatEtb(statements.balanceSheet.assets)],
        ['Ledger Total Liabilities', formatEtb(statements.balanceSheet.liabilities)],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right' } },
    });
    setPdfExport(preparePdfExport(doc, `financial_summary_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
    toast.success('Financial Summary PDF ready');
  };

  const handleExportSalesPDF = () => {
    if (!filteredSales.length) return toast.error('No sales data to export.');
    const doc = new jsPDF();
    const startY = createPdfHeader(doc, 'Sales Report');
    autoTable(doc, {
      startY,
      head: [['Receipt #', 'Date', 'Cashier', 'Method', 'Status', 'Total (ETB)']],
      body: filteredSales.map((s) => [
        s.receiptNumber || s.id?.slice(0, 8) || '-',
        safeFormatDate(s.date, 'yyyy-MM-dd HH:mm'),
        s.cashierName || '-',
        s.paymentMethod,
        s.paymentStatus || 'PAID',
        formatEtb(s.total),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, `sales_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
  };

  const handleExportPurchasesPDF = () => {
    if (!filteredPurchases.length) return toast.error('No purchase data to export.');
    const doc = new jsPDF();
    const startY = createPdfHeader(doc, 'Purchases Report');
    autoTable(doc, {
      startY,
      head: [['Invoice #', 'Supplier', 'Date', 'Status', 'Payment', 'Total (ETB)']],
      body: filteredPurchases.map((p) => [
        p.invoiceNumber || p.id?.slice(0, 8) || '-',
        p.supplierName || p.supplierId,
        safeFormatDate(p.date, 'yyyy-MM-dd'),
        p.status || 'RECEIVED',
        p.paymentStatus || 'PAID',
        formatEtb(p.total),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, `purchases_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
  };

  const handleExportExpensesPDF = () => {
    if (!filteredExpenses.length) return toast.error('No expenses to export.');
    const doc = new jsPDF();
    const startY = createPdfHeader(doc, 'Expenses Report');
    autoTable(doc, {
      startY,
      head: [['Date', 'Category', 'Description', 'Method', 'Amount (ETB)']],
      body: filteredExpenses.map((e) => [
        safeFormatDate(e.date, 'yyyy-MM-dd'),
        e.category,
        e.description || '-',
        e.paymentMethod || 'CASH',
        formatEtb(e.amount),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, `expenses_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
  };

  const handleExportInventoryPDF = () => {
    if (!products?.length) return toast.error('No products to export.');
    const doc = new jsPDF();
    const startY = createPdfHeader(doc, 'Inventory Valuation Report');
    autoTable(doc, {
      startY,
      head: [['Product', 'SKU', 'Stock', 'Cost (ETB)', 'Retail (ETB)', 'Stock Cost Value']],
      body: products.map((p) => [
        p.name,
        p.sku || '-',
        `${p.quantity} ${p.unit}`,
        formatEtb(p.costPrice),
        formatEtb(p.sellingPrice),
        formatEtb(p.quantity * p.costPrice),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, `inventory_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
  };

  const handleExportEmployeesPDF = () => {
    if (!employees?.length) return toast.error('No employees to export.');
    const doc = new jsPDF();
    const startY = createPdfHeader(doc, 'Employee & Payroll Roster');
    autoTable(doc, {
      startY,
      head: [['Name', 'Role', 'Phone', 'Status', 'Base Salary (ETB)']],
      body: employees.map((e) => [
        e.fullName,
        e.role,
        e.phone || e.email,
        e.status || 'ACTIVE',
        formatEtb(e.salary || 0),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, `employee_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{t('reports_and_analytics')}</h1>
          <p className="text-muted-foreground">Live sales, purchases, expenses, inventory valuation, payroll, and financial statements.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-auto h-9 text-xs" aria-label="From date" />
          <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-auto h-9 text-xs" aria-label="To date" />
          {(dateFrom || dateTo) && (
            <Button variant="ghost" size="sm" onClick={() => { setDateFrom(''); setDateTo(''); }}>
              Clear
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={handleExportSummaryPDF}>
            <Download className="mr-2 h-4 w-4" />
            Summary PDF
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <Printer className="mr-2 h-4 w-4" />
            Print
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center justify-between">
              Active Sales Revenue
              <TrendingUp className="h-4 w-4 text-emerald-500" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{formatCurrency(totalSalesRevenue)}</div>
            <p className="text-xs text-muted-foreground">{activeSales.length} valid invoices</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center justify-between">
              Gross Profit
              <TrendingUp className="h-4 w-4 text-emerald-500" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-emerald-600 tabular-nums">{formatCurrency(grossProfit)}</div>
            <p className="text-xs text-muted-foreground">Active Sales - COGS</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center justify-between">
              {t('total_expenses')}
              <TrendingUp className="h-4 w-4 text-destructive rotate-180" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive tabular-nums">{formatCurrency(totalExpenses)}</div>
            <p className="text-xs text-muted-foreground">Approved expenses</p>
          </CardContent>
        </Card>
        <Card className="bg-primary/5 border-primary/20">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center justify-between">
              {t('net_profit')}
              <PieChart className="h-4 w-4 text-primary" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className={cn('text-2xl font-bold tabular-nums', netProfit >= 0 ? 'text-emerald-600' : 'text-destructive')}>
              {formatCurrency(netProfit)}
            </div>
            <p className="text-xs text-muted-foreground">Sales Revenue - Expenses</p>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="sales" className="space-y-4">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="sales">Sales ({filteredSales.length})</TabsTrigger>
          <TabsTrigger value="purchases">Purchases ({filteredPurchases.length})</TabsTrigger>
          <TabsTrigger value="expenses">Expenses ({filteredExpenses.length})</TabsTrigger>
          <TabsTrigger value="inventory">Inventory ({products?.length || 0})</TabsTrigger>
          <TabsTrigger value="employees">Employees ({employees?.length || 0})</TabsTrigger>
          <TabsTrigger value="financial">Financial Statements</TabsTrigger>
        </TabsList>

        <TabsContent value="sales">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Sales Report</CardTitle>
                <CardDescription>All POS transactions including void audit status.</CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadCsv(
                      'sales_report.csv',
                      ['Receipt', 'Date', 'Cashier', 'Method', 'Status', 'Subtotal', 'Tax', 'Discount', 'Total'],
                      filteredSales.map((s) => [
                        s.receiptNumber || s.id,
                        safeFormatDate(s.date, 'yyyy-MM-dd HH:mm'),
                        s.cashierName || '-',
                        s.paymentMethod,
                        s.paymentStatus || 'PAID',
                        s.subtotal ?? s.total,
                        s.tax,
                        s.discount,
                        s.total,
                      ])
                    )
                  }
                >
                  CSV
                </Button>
                <Button size="sm" variant="outline" onClick={handleExportSalesPDF}>
                  PDF
                </Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Receipt #</TableHead>
                    <TableHead>{t('date')}</TableHead>
                    <TableHead>Cashier</TableHead>
                    <TableHead>{t('method')}</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">{t('total')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSales.slice(0, 50).map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-mono text-xs">{s.receiptNumber || s.id?.slice(0, 8)}</TableCell>
                      <TableCell className="text-xs">{safeFormatDate(s.date, 'MMM dd, yyyy HH:mm')}</TableCell>
                      <TableCell className="text-xs">{s.cashierName || '-'}</TableCell>
                      <TableCell><Badge variant="outline">{s.paymentMethod}</Badge></TableCell>
                      <TableCell>
                        <Badge variant={s.paymentStatus === 'VOIDED' ? 'destructive' : s.paymentStatus === 'PENDING_SYNC' ? 'secondary' : 'outline'}>
                          {s.paymentStatus || 'PAID'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatCurrency(s.total)}</TableCell>
                    </TableRow>
                  ))}
                  {filteredSales.length === 0 && (
                    <TableRow><TableCell colSpan={6} className="text-center h-20 text-muted-foreground">No sales in selected period.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="purchases">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><ShoppingBag className="h-4 w-4" /> Purchases Report</CardTitle>
                <CardDescription>Procurement invoices and supplier payment status.</CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadCsv(
                      'purchases_report.csv',
                      ['Invoice', 'Supplier', 'Date', 'Status', 'Payment Status', 'Paid', 'Total'],
                      filteredPurchases.map((p) => [
                        p.invoiceNumber || p.id,
                        p.supplierName || p.supplierId,
                        safeFormatDate(p.date, 'yyyy-MM-dd'),
                        p.status || 'RECEIVED',
                        p.paymentStatus || 'PAID',
                        p.paidAmount ?? p.total,
                        p.total,
                      ])
                    )
                  }
                >
                  CSV
                </Button>
                <Button size="sm" variant="outline" onClick={handleExportPurchasesPDF}>
                  PDF
                </Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Invoice #</TableHead>
                    <TableHead>Supplier</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Order Status</TableHead>
                    <TableHead>Payment</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredPurchases.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-mono text-xs">{p.invoiceNumber || p.id?.slice(0, 8)}</TableCell>
                      <TableCell>{p.supplierName || p.supplierId}</TableCell>
                      <TableCell className="text-xs">{safeFormatDate(p.date, 'MMM dd, yyyy')}</TableCell>
                      <TableCell><Badge variant="outline">{p.status || 'RECEIVED'}</Badge></TableCell>
                      <TableCell><Badge variant="secondary">{p.paymentStatus || 'PAID'}</Badge></TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatCurrency(p.total)}</TableCell>
                    </TableRow>
                  ))}
                  {filteredPurchases.length === 0 && (
                    <TableRow><TableCell colSpan={6} className="text-center h-20 text-muted-foreground">No purchases recorded.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="expenses">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4" /> Expenses Report</CardTitle>
                <CardDescription>Approved operational expenditures.</CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadCsv(
                      'expenses_report.csv',
                      ['Date', 'Category', 'Description', 'Method', 'Amount'],
                      filteredExpenses.map((e) => [
                        safeFormatDate(e.date, 'yyyy-MM-dd'),
                        e.category,
                        e.description || '',
                        e.paymentMethod || 'CASH',
                        e.amount,
                      ])
                    )
                  }
                >
                  CSV
                </Button>
                <Button size="sm" variant="outline" onClick={handleExportExpensesPDF}>
                  PDF
                </Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('date')}</TableHead>
                    <TableHead>{t('category')}</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">{t('amount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredExpenses.map((tx) => (
                    <TableRow key={tx.id}>
                      <TableCell className="text-xs">{safeFormatDate(tx.date, 'MMM dd, yyyy')}</TableCell>
                      <TableCell className="font-medium">{tx.category}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{tx.description || '-'}</TableCell>
                      <TableCell className="text-right text-destructive font-semibold tabular-nums">-{formatCurrency(tx.amount)}</TableCell>
                    </TableRow>
                  ))}
                  {filteredExpenses.length === 0 && (
                    <TableRow><TableCell colSpan={4} className="text-center h-20 text-muted-foreground">No approved expenses in selected period.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="inventory">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><Package className="h-4 w-4" /> Inventory Valuation</CardTitle>
                <CardDescription>
                  Total Cost Valuation: {formatCurrency(inventoryCostValue)} · Retail Value: {formatCurrency(inventoryRetailValue)}
                </CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadCsv(
                      'inventory_valuation.csv',
                      ['Name', 'SKU', 'Quantity', 'Unit', 'CostPrice', 'SellingPrice', 'CostValuation'],
                      (products || []).map((p) => [
                        p.name,
                        p.sku || '',
                        p.quantity,
                        p.unit,
                        p.costPrice,
                        p.sellingPrice,
                        roundEtb(p.quantity * p.costPrice),
                      ])
                    )
                  }
                >
                  CSV
                </Button>
                <Button size="sm" variant="outline" onClick={handleExportInventoryPDF}>
                  PDF
                </Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead>SKU</TableHead>
                    <TableHead>Stock</TableHead>
                    <TableHead className="text-right">Cost Value</TableHead>
                    <TableHead className="text-right">Retail Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(products || []).map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell className="text-xs font-mono">{p.sku || '-'}</TableCell>
                      <TableCell className="tabular-nums">{p.quantity} {p.unit}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCurrency(p.quantity * p.costPrice)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCurrency(p.quantity * p.sellingPrice)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="employees">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><Users className="h-4 w-4" /> Employee & Payroll Summary</CardTitle>
                <CardDescription>Staff roster, salaries, and {payslips?.length || 0} recorded payslip(s).</CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadCsv(
                      'employee_report.csv',
                      ['Name', 'Role', 'Phone', 'Status', 'Salary'],
                      (employees || []).map((e) => [e.fullName, e.role, e.phone || e.email, e.status || 'ACTIVE', e.salary || 0])
                    )
                  }
                >
                  CSV
                </Button>
                <Button size="sm" variant="outline" onClick={handleExportEmployeesPDF}>
                  PDF
                </Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Base Salary</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(employees || []).map((e) => (
                    <TableRow key={e.id}>
                      <TableCell className="font-medium">{e.fullName}</TableCell>
                      <TableCell><Badge variant="outline">{e.role}</Badge></TableCell>
                      <TableCell><Badge variant={e.status === 'SUSPENDED' ? 'destructive' : 'secondary'}>{e.status || 'ACTIVE'}</Badge></TableCell>
                      <TableCell className="text-right tabular-nums">{formatCurrency(e.salary || 0)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="financial">
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Income Statement (General Ledger)</CardTitle>
                <CardDescription>Computed from double-entry journal postings.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex justify-between"><span>Ledger Revenue</span><span className="font-semibold tabular-nums">{formatCurrency(statements.incomeStatement.revenue)}</span></div>
                <div className="flex justify-between"><span>Ledger Expenses</span><span className="font-semibold text-destructive tabular-nums">({formatCurrency(statements.incomeStatement.expenses)})</span></div>
                <div className="border-t pt-2 flex justify-between font-bold text-base">
                  <span>Net Income</span>
                  <span className="tabular-nums">{formatCurrency(statements.incomeStatement.netIncome)}</span>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Balance Sheet Snapshot</CardTitle>
                <CardDescription>Assets = Liabilities + Equity ({statements.balanceSheet.isBalanced ? 'Balanced' : 'Check Trial Balance'})</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex justify-between"><span>Total Assets</span><span className="font-semibold tabular-nums">{formatCurrency(statements.balanceSheet.assets)}</span></div>
                <div className="flex justify-between"><span>Total Liabilities</span><span className="font-semibold tabular-nums">{formatCurrency(statements.balanceSheet.liabilities)}</span></div>
                <div className="flex justify-between"><span>Total Equity + Retained Earnings</span><span className="font-semibold tabular-nums">{formatCurrency(statements.balanceSheet.totalEquity)}</span></div>
                <div className="border-t pt-2 flex justify-between font-bold text-base">
                  <span>Ending Cash Position</span>
                  <span className="tabular-nums">{formatCurrency(statements.cashFlow.endingCash)}</span>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
