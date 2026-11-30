import React, { useMemo, useState } from 'react';
import { db, type Product, type Sale, type SaleItem } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import { cn } from '@/src/lib/utils';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardFooter,
} from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import {
  Plus,
  Minus,
  Search,
  ShoppingCart,
  Trash2,
  CreditCard,
  Banknote,
  Smartphone,
  XCircle,
  Package,
  Receipt,
  RotateCcw,
  History,
  Download,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/src/components/ui/badge';
import { Separator } from '@/src/components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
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
} from '@/src/components/ui/dialog';
import { useTranslation } from '@/src/lib/i18n';
import {
  calculateCartTotals,
  executeAtomicSale,
  voidOrReverseSale,
  type PosCartItem,
} from '@/src/lib/posService';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { formatEtb, preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';

export default function POS() {
  const { currentCompany, currentUser } = useAuthStore();
  const { t, formatCurrency } = useTranslation();

  const products = useLiveQuery(async () => {
    if (!currentCompany) return [];
    const prods = await db.products.where('companyId').equals(currentCompany.id!).toArray();
    return prods.map((p) => ({
      ...p,
      sellingPrice: p.sellingPrice && p.sellingPrice > 0 ? p.sellingPrice : p.costPrice,
    }));
  }, [currentCompany?.id]);

  const recentSales = useLiveQuery(async () => {
    if (!currentCompany) return [];
    const list = await db.sales.where('companyId').equals(currentCompany.id!).toArray();
    return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [currentCompany?.id]);

  const [search, setSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [cart, setCart] = useState<PosCartItem[]>([]);
  const [discountAmount, setDiscountAmount] = useState<number>(0);
  const [customerName, setCustomerName] = useState('');
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK' | 'MOBILE'>('CASH');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checkoutKey, setCheckoutKey] = useState<string>(() => crypto.randomUUID());
  const [showMobileCart, setShowMobileCart] = useState(false);
  const [receiptData, setReceiptData] = useState<{ sale: Sale; items: SaleItem[] } | null>(null);
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const filteredProducts = useMemo(
    () =>
      products?.filter(
        (p) =>
          p.name.toLowerCase().includes(search.toLowerCase()) ||
          p.sku?.toLowerCase().includes(search.toLowerCase())
      ) || [],
    [products, search]
  );

  const filteredSales = useMemo(
    () =>
      recentSales?.filter(
        (s) =>
          (s.receiptNumber || s.id || '').toLowerCase().includes(historySearch.toLowerCase()) ||
          (s.customerName || '').toLowerCase().includes(historySearch.toLowerCase()) ||
          (s.cashierName || '').toLowerCase().includes(historySearch.toLowerCase())
      ) || [],
    [recentSales, historySearch]
  );

  const taxRate = currentCompany?.taxRate ?? 0;
  const totals = useMemo(
    () => calculateCartTotals(cart, taxRate, discountAmount),
    [cart, taxRate, discountAmount]
  );

  const canVoid =
    currentUser?.role === 'SUPER_ADMIN' ||
    currentUser?.role === 'COMPANY_ADMIN' ||
    currentUser?.role === 'MANAGER';

  const addToCart = (product: Product) => {
    if (product.quantity <= 0) {
      toast.error('Product out of stock');
      return;
    }

    setCart((prev) => {
      const existing = prev.find((item) => item.id === product.id);
      if (existing) {
        if (existing.cartQuantity >= product.quantity) {
          toast.error('Cannot add more than available stock');
          return prev;
        }
        return prev.map((item) =>
          item.id === product.id ? { ...item, cartQuantity: item.cartQuantity + 1 } : item
        );
      }
      return [...prev, { ...product, cartQuantity: 1 }];
    });
  };

  const updateQuantity = (id: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.id === id) {
            const newQty = Math.max(0, item.cartQuantity + delta);
            if (newQty > item.quantity) {
              toast.error('Exceeds available stock');
              return item;
            }
            return { ...item, cartQuantity: newQty };
          }
          return item;
        })
        .filter((item) => item.cartQuantity > 0)
    );
  };

  const updatePrice = (id: string, price: number) => {
    if (price < 0 || !Number.isFinite(price)) return;
    setCart((prev) =>
      prev.map((item) => (item.id === id ? { ...item, sellingPrice: price } : item))
    );
  };

  const removeFromCart = (id: string) => {
    setCart((prev) => prev.filter((item) => item.id !== id));
  };

  const handleCheckout = async () => {
    if (!currentCompany || !currentUser || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const result = await executeAtomicSale({
        company: currentCompany,
        user: currentUser,
        cart,
        paymentMethod,
        discountAmount,
        customerName,
        idempotencyKey: checkoutKey,
      });

      if (result.mode === 'online-confirmed') {
        toast.success(`Sale ${result.sale.receiptNumber} confirmed.`);
      } else {
        toast.info('Saved offline — queued for stock reconciliation when back online.');
      }

      setCart([]);
      setDiscountAmount(0);
      setCustomerName('');
      setCheckoutKey(crypto.randomUUID());
      setIsCheckoutOpen(false);
      setReceiptData({ sale: result.sale, items: result.saleItems });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Transaction failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadReceiptPdf = (sale: Sale, items: SaleItem[]) => {
    const doc = new jsPDF({ unit: 'mm', format: [80, 180] });
    doc.setFontSize(12);
    doc.text(currentCompany?.name || 'Ulee ERP', 40, 12, { align: 'center' });
    doc.setFontSize(8);
    if (currentCompany?.phone) doc.text(`Tel: ${currentCompany.phone}`, 40, 17, { align: 'center' });
    if (currentCompany?.taxId) doc.text(`TIN: ${currentCompany.taxId}`, 40, 21, { align: 'center' });

    doc.text(`Receipt: ${sale.receiptNumber || sale.id?.slice(0, 8)}`, 6, 28);
    doc.text(`Date: ${safeFormatDate(sale.date, 'yyyy-MM-dd HH:mm')}`, 6, 32);
    doc.text(`Cashier: ${sale.cashierName || '-'}`, 6, 36);
    if (sale.customerName) doc.text(`Customer: ${sale.customerName}`, 6, 40);

    autoTable(doc, {
      startY: 44,
      margin: { left: 4, right: 4 },
      head: [['Item', 'Qty', 'Total']],
      body: items.map((i) => [
        (i.productName || i.productId).slice(0, 18),
        String(i.quantity),
        formatEtb(i.totalPrice),
      ]),
      theme: 'plain',
      styles: { fontSize: 7.5, cellPadding: 1 },
    });

    const finalY = (doc as any).lastAutoTable?.finalY || 90;
    doc.setFontSize(8);
    doc.text(`Subtotal: ${formatEtb(sale.subtotal ?? sale.total)}`, 74, finalY + 6, { align: 'right' });
    if (sale.discount > 0) {
      doc.text(`Discount: -${formatEtb(sale.discount)}`, 74, finalY + 10, { align: 'right' });
    }
    if (sale.tax > 0) {
      doc.text(`Tax (${sale.taxRate || 0}%): ${formatEtb(sale.tax)}`, 74, finalY + 14, { align: 'right' });
    }
    doc.setFontSize(10);
    doc.text(`TOTAL: ${formatEtb(sale.total)}`, 74, finalY + 20, { align: 'right' });
    doc.setFontSize(7.5);
    doc.text(`Method: ${sale.paymentMethod} | Status: ${sale.paymentStatus || 'PAID'}`, 40, finalY + 27, {
      align: 'center',
    });

    setPdfExport(
      preparePdfExport(doc, `receipt_${sale.receiptNumber || sale.id?.slice(0, 8)}.pdf`)
    );
  };

  const openExistingReceipt = async (sale: Sale) => {
    const items = await db.saleItems.where('saleId').equals(sale.id!).toArray();
    setReceiptData({ sale, items });
  };

  const handleConfirmVoid = async () => {
    if (!voidTarget || !currentUser || !voidReason.trim()) {
      toast.error('Please enter a reason to void this sale.');
      return;
    }
    try {
      await voidOrReverseSale({
        saleId: voidTarget.id!,
        reason: voidReason.trim(),
        actor: currentUser,
      });
      toast.success(`Sale ${voidTarget.receiptNumber || voidTarget.id?.slice(0, 8)} voided and stock restored.`);
      setVoidTarget(null);
      setVoidReason('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to void sale');
    }
  };

  if (!currentCompany) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-muted-foreground">
          Select or register a company workspace to use Point of Sale.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Tabs defaultValue="register" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="register" className="gap-2">
              <ShoppingCart className="h-4 w-4" />
              POS Register
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-2">
              <History className="h-4 w-4" />
              Sales & Receipts ({recentSales?.length || 0})
            </TabsTrigger>
          </TabsList>
          {taxRate > 0 && (
            <Badge variant="outline" className="tabular-nums">
              Company Tax Rate: {taxRate}%
            </Badge>
          )}
        </div>

        <TabsContent value="register" className="mt-0">
          <div className="flex flex-col md:flex-row gap-4 h-[calc(100vh-220px)] md:h-[calc(100vh-175px)] overflow-hidden">
            {/* Product Grid */}
            <div className="flex-1 flex flex-col gap-3 min-h-0 overflow-hidden">
              <div className="relative">
                <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={`${t('search')} by product name or SKU...`}
                  className="pl-10 h-10"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              <div className="flex-1 overflow-y-auto min-h-0">
                <div className="grid grid-cols-2 gap-3 pb-36 md:pb-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {filteredProducts.map((product) => (
                    <Card
                      key={product.id}
                      className={cn(
                        'group cursor-pointer overflow-hidden transition-all h-fit border',
                        product.quantity <= 0
                          ? 'opacity-60 border-destructive/30'
                          : 'hover:ring-2 hover:ring-primary'
                      )}
                      onClick={() => addToCart(product)}
                    >
                      <div className="aspect-[4/3] bg-muted/40 flex items-center justify-center relative">
                        <Package className="h-8 w-8 text-muted-foreground/30" />
                        <div className="absolute top-1.5 right-1.5">
                          <Badge
                            variant={product.quantity <= 0 ? 'destructive' : 'secondary'}
                            className="text-[10px] px-1.5 h-5 tabular-nums"
                          >
                            {product.quantity <= 0 ? 'OOS' : `${product.quantity} ${product.unit}`}
                          </Badge>
                        </div>
                      </div>
                      <CardContent className="p-2.5">
                        <h3 className="font-semibold text-xs truncate" title={product.name}>
                          {product.name}
                        </h3>
                        <div className="flex items-center justify-between mt-1">
                          <span className="text-sm font-bold text-primary tabular-nums">
                            {formatCurrency(product.sellingPrice)}
                          </span>
                          <Plus className="h-3.5 w-3.5 text-muted-foreground" />
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                  {filteredProducts.length === 0 && (
                    <div className="col-span-full py-12 text-center text-sm text-muted-foreground">
                      No matching products found.
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Cart Sidebar */}
            <Card
              className={cn(
                'flex flex-col h-full bg-card shadow-md border shrink-0 md:relative transition-all duration-200',
                'w-full md:w-[360px] lg:w-[400px]',
                'fixed inset-0 z-[60] bg-background md:bg-card md:z-0 rounded-none md:rounded-xl md:h-full',
                showMobileCart ? 'flex' : 'hidden md:flex'
              )}
            >
              <CardHeader className="py-3 px-4 border-b flex-row items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShoppingCart className="h-4 w-4 text-primary" />
                  <CardTitle className="text-base">Current Sale</CardTitle>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-xs tabular-nums">
                    {cart.length} items
                  </Badge>
                  {cart.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs text-muted-foreground"
                      onClick={() => setCart([])}
                    >
                      Clear
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="md:hidden h-8 w-8"
                    onClick={() => setShowMobileCart(false)}
                  >
                    <XCircle className="h-5 w-5" />
                  </Button>
                </div>
              </CardHeader>

              <CardContent className="flex-1 p-0 overflow-hidden">
                <div className="h-full overflow-y-auto px-4">
                  <div className="py-3 space-y-3 pb-24 md:pb-4">
                    {cart.length > 0 ? (
                      cart.map((item) => (
                        <div key={item.id} className="flex gap-2 items-center border-b pb-2">
                          <div className="flex-1 min-w-0">
                            <p className="font-semibold text-xs truncate">{item.name}</p>
                            <div className="flex items-center gap-2 mt-1">
                              <Input
                                type="number"
                                min={0}
                                step="0.01"
                                className="h-6 w-20 text-xs px-1.5 tabular-nums"
                                value={item.sellingPrice}
                                onChange={(e) => updatePrice(item.id!, parseFloat(e.target.value) || 0)}
                              />
                              <div className="flex items-center gap-1">
                                <Button
                                  size="icon"
                                  variant="outline"
                                  className="h-6 w-6"
                                  onClick={() => updateQuantity(item.id!, -1)}
                                >
                                  <Minus className="h-3 w-3" />
                                </Button>
                                <span className="text-xs font-bold w-6 text-center tabular-nums">
                                  {item.cartQuantity}
                                </span>
                                <Button
                                  size="icon"
                                  variant="outline"
                                  className="h-6 w-6"
                                  onClick={() => updateQuantity(item.id!, 1)}
                                >
                                  <Plus className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1">
                            <span className="text-xs font-bold tabular-nums">
                              {formatCurrency(item.sellingPrice * item.cartQuantity)}
                            </span>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-6 w-6 text-muted-foreground hover:text-destructive"
                              onClick={() => removeFromCart(item.id!)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="flex flex-col items-center justify-center h-40 text-muted-foreground text-center">
                        <ShoppingCart className="h-8 w-8 mb-2 opacity-20" />
                        <p className="text-xs">Tap products to add them to the cart</p>
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>

              <CardFooter className="flex-col gap-2.5 p-3.5 border-t bg-muted/20 sticky bottom-0 w-full mt-auto">
                <div className="w-full space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{t('subtotal')}</span>
                    <span className="font-medium tabular-nums">{formatCurrency(totals.subtotal)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('discount')} (ETB)</span>
                    <Input
                      type="number"
                      min={0}
                      max={totals.subtotal}
                      step="0.01"
                      className="h-7 w-24 text-right text-xs tabular-nums"
                      value={discountAmount || ''}
                      placeholder="0.00"
                      onChange={(e) => setDiscountAmount(Math.max(0, parseFloat(e.target.value) || 0))}
                    />
                  </div>
                  {totals.tax > 0 && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        {t('tax')} ({taxRate}%)
                      </span>
                      <span className="font-medium tabular-nums">{formatCurrency(totals.tax)}</span>
                    </div>
                  )}
                  <Separator />
                  <div className="flex justify-between font-bold text-sm pt-0.5">
                    <span>{t('total')}</span>
                    <span className="text-primary text-base tabular-nums">{formatCurrency(totals.total)}</span>
                  </div>
                </div>
                <Button
                  className="w-full h-10 font-bold"
                  disabled={cart.length === 0}
                  onClick={() => {
                    setCheckoutKey(crypto.randomUUID());
                    setIsCheckoutOpen(true);
                    setShowMobileCart(false);
                  }}
                >
                  <CreditCard className="mr-2 h-4 w-4" />
                  {t('checkout')}
                </Button>
              </CardFooter>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="history">
          <Card>
            <CardHeader>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <CardTitle>Sales Ledger & Receipts</CardTitle>
                <div className="relative w-full sm:w-72">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search receipt #, customer, cashier..."
                    className="pl-9"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Receipt #</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Cashier</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSales.slice(0, 50).map((sale) => (
                    <TableRow key={sale.id}>
                      <TableCell className="font-mono text-xs font-semibold">
                        {sale.receiptNumber || sale.id?.slice(0, 8)}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {safeFormatDate(sale.date, 'yyyy-MM-dd HH:mm')}
                      </TableCell>
                      <TableCell className="text-xs">{sale.cashierName || '-'}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px]">
                          {sale.paymentMethod}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            sale.paymentStatus === 'VOIDED'
                              ? 'destructive'
                              : sale.paymentStatus === 'PENDING_SYNC'
                              ? 'secondary'
                              : 'default'
                          }
                          className="text-[10px]"
                        >
                          {sale.paymentStatus || 'PAID'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-bold tabular-nums">
                        {formatCurrency(sale.total)}
                      </TableCell>
                      <TableCell className="text-right space-x-1">
                        <Button
                          size="icon"
                          variant="ghost"
                          title="View Receipt"
                          onClick={() => openExistingReceipt(sale)}
                        >
                          <Receipt className="h-4 w-4" />
                        </Button>
                        {canVoid && sale.paymentStatus !== 'VOIDED' && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="text-destructive"
                            title="Void / Reverse Sale"
                            onClick={() => setVoidTarget(sale)}
                          >
                            <RotateCcw className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {filteredSales.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                        No sales recorded yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Mobile Floating Cart Button */}
      {cart.length > 0 && !showMobileCart && (
        <div className="md:hidden fixed bottom-[76px] inset-x-4 z-40">
          <Button
            className="w-full h-12 shadow-xl rounded-xl flex items-center justify-between px-5"
            onClick={() => setShowMobileCart(true)}
          >
            <div className="flex items-center gap-2">
              <ShoppingCart className="h-5 w-5" />
              <span>View Cart ({cart.length})</span>
            </div>
            <span className="font-bold tabular-nums">{formatCurrency(totals.total)}</span>
          </Button>
        </div>
      )}

      {/* Checkout Dialog */}
      <Dialog open={isCheckoutOpen} onOpenChange={setIsCheckoutOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Confirm Sale</DialogTitle>
            <DialogDescription>Review totals and select payment method.</DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-2">
            <div className="flex flex-col items-center justify-center text-center p-5 bg-muted/50 rounded-xl">
              <span className="text-xs text-muted-foreground uppercase tracking-wider">Amount Due</span>
              <span className="text-3xl font-bold text-primary tabular-nums mt-1">
                {formatCurrency(totals.total)}
              </span>
              <span className="text-xs text-muted-foreground mt-1 tabular-nums">
                Subtotal {formatCurrency(totals.subtotal)}
                {totals.discount > 0 ? ` · Discount -${formatCurrency(totals.discount)}` : ''}
                {totals.tax > 0 ? ` · Tax +${formatCurrency(totals.tax)}` : ''}
              </span>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="customerName">Customer Name (Optional)</Label>
              <Input
                id="customerName"
                placeholder="Walk-in Customer"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              {(['CASH', 'BANK', 'MOBILE'] as const).map((method) => {
                const Icon = method === 'CASH' ? Banknote : method === 'BANK' ? CreditCard : Smartphone;
                return (
                  <Button
                    key={method}
                    type="button"
                    variant={paymentMethod === method ? 'default' : 'outline'}
                    className="flex-col h-18 gap-1.5"
                    onClick={() => setPaymentMethod(method)}
                  >
                    <Icon className="h-5 w-5" />
                    <span className="text-xs capitalize">{method.toLowerCase()}</span>
                  </Button>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setIsCheckoutOpen(false)} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button onClick={handleCheckout} disabled={isSubmitting}>
              {isSubmitting ? 'Processing...' : 'Complete Sale'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Receipt Modal */}
      <Dialog open={Boolean(receiptData)} onOpenChange={(o) => !o && setReceiptData(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-primary" />
              Sales Receipt
            </DialogTitle>
            <DialogDescription>
              {receiptData?.sale.receiptNumber} · {receiptData?.sale.paymentStatus || 'PAID'}
            </DialogDescription>
          </DialogHeader>
          {receiptData && (
            <div className="space-y-3 text-sm">
              <div className="rounded-lg border p-3 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Company</span>
                  <span className="font-semibold">{currentCompany.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Cashier</span>
                  <span>{receiptData.sale.cashierName || '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Date</span>
                  <span className="tabular-nums">{safeFormatDate(receiptData.sale.date, 'yyyy-MM-dd HH:mm')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Payment</span>
                  <span>{receiptData.sale.paymentMethod}</span>
                </div>
              </div>

              <div className="border rounded-lg divide-y max-h-48 overflow-y-auto">
                {receiptData.items.map((item) => (
                  <div key={item.id} className="flex justify-between px-3 py-2 text-xs">
                    <span>
                      {item.productName || item.productId} × {item.quantity}
                    </span>
                    <span className="font-semibold tabular-nums">{formatCurrency(item.totalPrice)}</span>
                  </div>
                ))}
              </div>

              <div className="space-y-1 text-xs pt-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="tabular-nums">{formatCurrency(receiptData.sale.subtotal ?? receiptData.sale.total)}</span>
                </div>
                {receiptData.sale.discount > 0 && (
                  <div className="flex justify-between text-emerald-600">
                    <span>Discount</span>
                    <span className="tabular-nums">-{formatCurrency(receiptData.sale.discount)}</span>
                  </div>
                )}
                {receiptData.sale.tax > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Tax ({receiptData.sale.taxRate || 0}%)</span>
                    <span className="tabular-nums">{formatCurrency(receiptData.sale.tax)}</span>
                  </div>
                )}
                <Separator />
                <div className="flex justify-between font-bold text-base pt-1">
                  <span>Total</span>
                  <span className="text-primary tabular-nums">{formatCurrency(receiptData.sale.total)}</span>
                </div>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setReceiptData(null)}>
              Close
            </Button>
            {receiptData && (
              <Button
                className="gap-2"
                onClick={() => handleDownloadReceiptPdf(receiptData.sale, receiptData.items)}
              >
                <Download className="h-4 w-4" />
                Receipt PDF
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Void Sale Dialog */}
      <Dialog open={Boolean(voidTarget)} onOpenChange={(o) => !o && setVoidTarget(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Void & Reverse Sale</DialogTitle>
            <DialogDescription>
              Reversing {voidTarget?.receiptNumber || voidTarget?.id?.slice(0, 8)} restores sold stock and records an auditable reversal entry.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="voidReason">Reason for reversal</Label>
            <Input
              id="voidReason"
              placeholder="e.g., Customer return / duplicate entry"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoidTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleConfirmVoid}>
              Confirm Void
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
