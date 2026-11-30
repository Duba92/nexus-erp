import { db, type Product } from '@/src/lib/db';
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
import { Button } from '@/src/components/ui/button';
import { FileText, Download, Printer, PieChart, BarChart3, TrendingUp } from 'lucide-react';
import { Badge } from '@/src/components/ui/badge';
import { format } from 'date-fns';
import { cn } from '@/src/lib/utils';
import { toast } from 'sonner';
import { useState } from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

import { useTranslation } from '@/src/lib/i18n';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { formatEtb, preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';

export default function Reports() {
  const { currentCompany, currentUser } = useAuthStore();
  const { t, formatCurrency } = useTranslation();
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);
  
  const sales = useLiveQuery(() => {
    if (currentCompany) return db.sales.where('companyId').equals(currentCompany.id!).reverse().toArray();
    if (isSuperAdmin) return db.sales.reverse().toArray();
    return [];
  }, [currentCompany, isSuperAdmin]);

  const saleItems = useLiveQuery(() => {
    if (currentCompany) return db.saleItems.toArray(); // We'll filter sales first
    if (isSuperAdmin) return db.saleItems.toArray();
    return [];
  }, [currentCompany, isSuperAdmin]);

  const products = useLiveQuery(() => {
    if (currentCompany) return db.products.where('companyId').equals(currentCompany.id!).toArray();
    if (isSuperAdmin) return db.products.toArray();
    return [];
  }, [currentCompany, isSuperAdmin]);

  const transactions = useLiveQuery(() => {
    if (currentCompany) return db.transactions.where('companyId').equals(currentCompany.id!).reverse().toArray();
    if (isSuperAdmin) return db.transactions.reverse().toArray();
    return [];
  }, [currentCompany, isSuperAdmin]);

  const totalIncome = transactions?.filter(t => t.type === 'INCOME').reduce((acc, t) => acc + t.amount, 0) || 0;
  const totalExpenses = transactions?.filter(t => t.type === 'EXPENSE').reduce((acc, t) => acc + t.amount, 0) || 0;
  
  const realProfit = useLiveQuery(async () => {
    let salesQuery;
    if (currentCompany) {
      salesQuery = db.sales.where('companyId').equals(currentCompany.id!);
    } else if (isSuperAdmin) {
      salesQuery = db.sales;
    } else {
      return 0;
    }

    const comps = await salesQuery.toArray();
    const saleIds = comps.map(s => s.id!);
    const items = await db.saleItems.where('saleId').anyOf(saleIds).toArray();
    
    let productsQuery;
    if (currentCompany) {
      productsQuery = db.products.where('companyId').equals(currentCompany.id!);
    } else {
      productsQuery = db.products;
    }
    const prods = await productsQuery.toArray();
    const prodMap = new Map<string, Product>(prods.map(p => [p.id!, p]));
    
    return items.reduce((acc, item) => {
      const prod = prodMap.get(item.productId);
      if (prod) {
        return acc + (item.totalPrice - (prod.costPrice * item.quantity));
      }
      return acc;
    }, 0);
  }, [currentCompany, isSuperAdmin]);

  const netProfit = totalIncome - totalExpenses;

  const handleExportSalesPDF = () => {
    if (!sales || sales.length === 0) {
      toast.error('No sales data to export.');
      return;
    }
    try {
      const doc = new jsPDF();
      doc.setFontSize(18);
      doc.text('ULLE POS - Sales Report', 14, 20);

      doc.setFontSize(10);
      doc.text(`Generated on: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 28);
      if (currentCompany?.name) {
        doc.text(`Company: ${currentCompany.name}`, 14, 34);
      }

      const headers = [['Sale ID', 'Date', 'Payment Method', 'Total Amount (ETB)']];
      const rows = sales.map((s) => [
        s.id || '-',
        safeFormatDate(s.date, 'yyyy-MM-dd HH:mm'),
        s.paymentMethod || '-',
        formatEtb(s.total),
      ]);

      autoTable(doc, {
        startY: 40,
        head: headers,
        body: rows,
        theme: 'striped',
        headStyles: { fillColor: [79, 70, 229] },
        styles: { fontSize: 9 },
      });

      const exportData = preparePdfExport(doc, `sales_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`);
      setPdfExport(exportData);
      toast.success('Sales PDF ready to download');
    } catch (err) {
      console.error('Sales PDF generation failed:', err);
      toast.error('Failed to generate Sales PDF');
    }
  };

  const handleExportExpensesPDF = () => {
    const expensesList = transactions?.filter(t => t.type === 'EXPENSE') || [];
    if (expensesList.length === 0) {
      toast.error('No expense data to export.');
      return;
    }
    try {
      const doc = new jsPDF();
      doc.setFontSize(18);
      doc.text('ULLE POS - Expenses Report', 14, 20);

      doc.setFontSize(10);
      doc.text(`Generated on: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 28);
      if (currentCompany?.name) {
        doc.text(`Company: ${currentCompany.name}`, 14, 34);
      }

      const headers = [['Expense ID', 'Category', 'Description', 'Amount (ETB)', 'Date']];
      const rows = expensesList.map((e) => [
        e.id || '-',
        e.category || '-',
        e.description || '-',
        formatEtb(e.amount),
        safeFormatDate(e.date, 'yyyy-MM-dd'),
      ]);

      autoTable(doc, {
        startY: 40,
        head: headers,
        body: rows,
        theme: 'striped',
        headStyles: { fillColor: [79, 70, 229] },
        styles: { fontSize: 9 },
      });

      const exportData = preparePdfExport(doc, `expenses_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`);
      setPdfExport(exportData);
      toast.success('Expenses PDF ready to download');
    } catch (err) {
      console.error('Expenses PDF generation failed:', err);
      toast.error('Failed to generate Expenses PDF');
    }
  };

  const handleExportSummaryPDF = () => {
    try {
      const doc = new jsPDF();
      doc.setFontSize(18);
      doc.text('ULLE POS - Financial Summary Report', 14, 20);

      doc.setFontSize(10);
      doc.text(`Generated on: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 28);
      if (currentCompany?.name) {
        doc.text(`Company: ${currentCompany.name}`, 14, 34);
      }

      const summaryHeaders = [['Financial Metric', 'Value (ETB)']];
      const summaryRows = [
        ['Total Income/Revenue', formatEtb(totalIncome)],
        ['Total Cost of Sales', formatEtb(totalIncome - (realProfit || 0))],
        ['Real Gross Profit', formatEtb(realProfit || 0)],
        ['Total Expenses', formatEtb(totalExpenses)],
        ['Net Profit', formatEtb(netProfit)],
      ];

      autoTable(doc, {
        startY: 40,
        head: summaryHeaders,
        body: summaryRows,
        theme: 'grid',
        headStyles: { fillColor: [79, 70, 229] },
        styles: { fontSize: 10, cellPadding: 5 },
        columnStyles: {
          0: { fontStyle: 'bold' },
          1: { halign: 'right' },
        },
      });

      const exportData = preparePdfExport(doc, `financial_summary_${format(new Date(), 'yyyy-MM-dd')}.pdf`);
      setPdfExport(exportData);
      toast.success('Financial Summary PDF ready to download');
    } catch (err) {
      console.error('Summary PDF generation failed:', err);
      toast.error('Failed to generate Financial Summary PDF');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{t('reports_and_analytics')}</h1>
          <p className="text-muted-foreground">{t('system_overview')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleExportSummaryPDF}>
            <Download className="mr-2 h-4 w-4" />
            Summary (PDF)
          </Button>
          <Button variant="outline" onClick={handleExportSalesPDF}>
            <Download className="mr-2 h-4 w-4" />
            Sales (PDF)
          </Button>
          <Button variant="outline" onClick={handleExportExpensesPDF}>
            <Download className="mr-2 h-4 w-4" />
            Expenses (PDF)
          </Button>
          <Button variant="outline" onClick={() => window.print()}>
            <Printer className="mr-2 h-4 w-4" />
            Print Page
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center justify-between">
              {t('total_revenue')}
              <TrendingUp className="h-4 w-4 text-emerald-500" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(totalIncome)}</div>
            <p className="text-xs text-muted-foreground">{t('income')}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center justify-between">
              Real Profit
              <TrendingUp className="h-4 w-4 text-emerald-500" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-emerald-600">{formatCurrency(realProfit || 0)}</div>
            <p className="text-xs text-muted-foreground">Revenue - Item Cost</p>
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
            <div className="text-2xl font-bold text-destructive">{formatCurrency(totalExpenses)}</div>
            <p className="text-xs text-muted-foreground">{t('expense')}</p>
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
            <div className={cn(
              "text-2xl font-bold",
              netProfit >= 0 ? "text-emerald-500" : "text-destructive"
            )}>
              {formatCurrency(netProfit)}
            </div>
            <p className="text-xs text-muted-foreground">Income - Expenses</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5" />
              {t('latest_sales')}
            </CardTitle>
            <CardDescription>{t('latest_sales')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Inv #</TableHead>
                  <TableHead>{t('date')}</TableHead>
                  <TableHead>{t('method')}</TableHead>
                  <TableHead className="text-right">{t('total')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sales && sales.length > 0 ? (
                  <>
                    {sales.slice(0, 10).map((s) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium text-xs">#{s.id?.slice(0, 8)}</TableCell>
                        <TableCell className="text-xs">{format(s.date, 'MMM dd, HH:mm')}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[10px]">{s.paymentMethod}</Badge>
                        </TableCell>
                        <TableCell className="text-right font-bold text-emerald-600">
                          {formatCurrency(s.total)}
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="bg-muted/50 font-bold">
                      <TableCell colSpan={3}>TOTAL REVENUE</TableCell>
                      <TableCell className="text-right text-emerald-600">
                        {formatCurrency(sales.reduce((acc, s) => acc + s.total, 0))}
                      </TableCell>
                    </TableRow>
                  </>
                ) : (
                  <TableRow>
                    <TableCell colSpan={4} className="h-24 text-center">{t('no_recent_activity')}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5" />
              {t('recent_transactions')}
            </CardTitle>
            <CardDescription>{t('expense')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('category')}</TableHead>
                  <TableHead>{t('date')}</TableHead>
                  <TableHead className="text-right">{t('amount')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {transactions?.filter(t => t.type === 'EXPENSE').slice(0, 10).map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-medium">{t.category}</TableCell>
                    <TableCell className="text-xs">{format(t.date, 'MMM dd')}</TableCell>
                    <TableCell className="text-right text-destructive font-bold">
                      -{formatCurrency(t.amount)}
                    </TableCell>
                  </TableRow>
                ))}
                {transactions?.filter(t => t.type === 'EXPENSE').length ? (
                   <TableRow className="bg-muted/50 font-bold">
                    <TableCell colSpan={2}>TOTAL EXPENSES</TableCell>
                    <TableCell className="text-right text-destructive">
                      -{formatCurrency(transactions.filter(t => t.type === 'EXPENSE').reduce((acc, t) => acc + t.amount, 0))}
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow>
                    <TableCell colSpan={3} className="h-24 text-center">{t('no_recent_activity')}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
