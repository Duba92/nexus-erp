import React, { useMemo, useState } from 'react';
import { db, roundEtb, type Purchase, type PurchaseItem, type Supplier } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';
import { ensureDefaultAccounts, postJournalEntry } from '@/src/lib/accounting';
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
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import { Badge } from '@/src/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import { Plus, Download, Truck, CheckCircle2, Trash2, CreditCard } from 'lucide-react';

interface DraftLine {
  productId: string;
  productName: string;
  quantity: number;
  costPrice: number;
}

export default function Purchases() {
  const { currentCompany, currentUser } = useAuthStore();
  const { formatCurrency } = useTranslation();
  const companyId = currentCompany?.id;
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';

  const [isPoOpen, setIsPoOpen] = useState(false);
  const [isSupplierOpen, setIsSupplierOpen] = useState(false);
  const [paymentTarget, setPaymentTarget] = useState<Purchase | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'CASH' | 'BANK' | 'MOBILE'>('BANK');
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const [supplierForm, setSupplierForm] = useState({ name: '', phone: '', email: '', address: '' });
  const [poForm, setPoForm] = useState({
    supplierId: '',
    invoiceNumber: '',
    paymentMethod: 'BANK' as 'CASH' | 'BANK' | 'MOBILE',
    paidAmount: '0',
    receiveImmediately: true,
    notes: '',
  });
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [lineInput, setLineInput] = useState({ productId: '', quantity: '1', costPrice: '' });

  const suppliers = useLiveQuery(() => {
    if (companyId) return db.suppliers.where('companyId').equals(companyId).toArray();
    if (isSuperAdmin) return db.suppliers.toArray();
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

  const supplierPayments = useLiveQuery(() => {
    if (companyId) return db.supplierPayments.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.supplierPayments.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const poSubtotal = useMemo(
    () => roundEtb(lines.reduce((s, l) => s + l.quantity * l.costPrice, 0)),
    [lines]
  );

  const handleAddSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !currentUser) return toast.error('Select a company first.');
    if (!supplierForm.name.trim()) return toast.error('Supplier name is required.');

    const sup: Supplier = {
      id: crypto.randomUUID(),
      companyId,
      name: supplierForm.name.trim(),
      phone: supplierForm.phone.trim() || undefined,
      email: supplierForm.email.trim() || undefined,
      address: supplierForm.address.trim() || undefined,
      balance: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    await db.suppliers.put(sup);
    await syncWrite({ companyId, collection: 'suppliers', docId: sup.id!, operation: 'CREATE', payload: sup });
    await recordAuditLog({
      companyId,
      actor: currentUser,
      action: 'SUPPLIER_CREATED',
      entityType: 'SUPPLIER',
      entityId: sup.id!,
      summary: `Registered supplier ${sup.name}`,
    });

    setSupplierForm({ name: '', phone: '', email: '', address: '' });
    setIsSupplierOpen(false);
    toast.success('Supplier saved');
  };

  const handleAddLine = () => {
    const prod = products?.find((p) => p.id === lineInput.productId);
    if (!prod) return toast.error('Select a product.');
    const qty = Number(lineInput.quantity);
    const cost = Number(lineInput.costPrice || prod.costPrice);
    if (!Number.isFinite(qty) || qty <= 0) return toast.error('Quantity must be greater than zero.');
    if (!Number.isFinite(cost) || cost < 0) return toast.error('Cost price must be zero or greater.');

    setLines((prev) => [
      ...prev,
      { productId: prod.id!, productName: prod.name, quantity: qty, costPrice: roundEtb(cost) },
    ]);
    setLineInput({ productId: '', quantity: '1', costPrice: '' });
  };

  const receiveGoodsIntoInventory = async (purchase: Purchase, poItems: PurchaseItem[]) => {
    if (!currentUser) return;
    const now = new Date();
    for (const item of poItems) {
      const prod = await db.products.get(item.productId);
      if (!prod) continue;
      const prevQty = Number(prod.quantity || 0);
      const newQty = prevQty + item.quantity;
      await db.products.update(prod.id!, {
        quantity: newQty,
        costPrice: item.costPrice,
        updatedAt: now,
      });
      await syncWrite({
        companyId: purchase.companyId,
        collection: 'products',
        docId: prod.id!,
        operation: 'UPDATE',
        payload: { quantity: newQty, costPrice: item.costPrice },
      });

      const mvId = crypto.randomUUID();
      const mv = {
        id: mvId,
        companyId: purchase.companyId,
        productId: prod.id!,
        productName: prod.name,
        type: 'PURCHASE' as const,
        quantityDelta: item.quantity,
        previousQty: prevQty,
        newQty,
        referenceId: purchase.id!,
        referenceType: 'PURCHASE',
        actorId: currentUser.id!,
        actorName: currentUser.fullName,
        reason: `Goods Received (${purchase.invoiceNumber || purchase.id?.slice(0, 8)})`,
        createdAt: now,
      };
      await db.stockMovements.put(mv);
      await syncWrite({ companyId: purchase.companyId, collection: 'stockMovements', docId: mvId, operation: 'CREATE', payload: mv });
    }

    // Post accounting journal entry: DR Inventory Asset (1200), CR Cash/Bank or Accounts Payable (2000)
    try {
      const accounts = await ensureDefaultAccounts(purchase.companyId);
      const invAcc = accounts.find((a) => a.code === '1200');
      const apAcc = accounts.find((a) => a.code === '2000');
      const cashAcc = accounts.find((a) => a.code === (purchase.paymentMethod === 'CASH' ? '1000' : '1010'));
      const paid = roundEtb(purchase.paidAmount || 0);
      const unpaid = roundEtb(Math.max(0, purchase.total - paid));
      if (invAcc && (cashAcc || apAcc)) {
        const jLines = [
          { accountId: invAcc.id!, accountCode: invAcc.code, accountName: invAcc.name, debit: purchase.total, credit: 0 },
        ];
        if (paid > 0 && cashAcc) {
          jLines.push({ accountId: cashAcc.id!, accountCode: cashAcc.code, accountName: cashAcc.name, debit: 0, credit: paid });
        }
        if (unpaid > 0 && apAcc) {
          jLines.push({ accountId: apAcc.id!, accountCode: apAcc.code, accountName: apAcc.name, debit: 0, credit: unpaid });
        }
        await postJournalEntry({
          companyId: purchase.companyId,
          description: `Goods Received ${purchase.invoiceNumber || purchase.id?.slice(0, 8)} (${purchase.supplierName})`,
          date: now,
          referenceId: purchase.id,
          referenceType: 'PURCHASE',
          lines: jLines,
          actorId: currentUser.id!,
        });
      }
    } catch (err) {
      console.warn('Purchase journal posting warning:', err);
    }
  };

  const handleCreatePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !currentUser) return toast.error('Active company required.');
    const supplier = suppliers?.find((s) => s.id === poForm.supplierId);
    if (!supplier) return toast.error('Select a supplier.');
    if (!lines.length) return toast.error('Add at least one line item.');

    const now = new Date();
    const total = poSubtotal;
    const paidAmount = roundEtb(Math.min(total, Math.max(0, Number(poForm.paidAmount) || 0)));
    const paymentStatus: Purchase['paymentStatus'] =
      paidAmount <= 0 ? 'UNPAID' : paidAmount >= total ? 'PAID' : 'PARTIAL';
    const purchaseId = crypto.randomUUID();
    const invoiceNumber =
      poForm.invoiceNumber.trim() || `PO-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${purchaseId.slice(0, 5).toUpperCase()}`;

    const purchase: Purchase = {
      id: purchaseId,
      companyId,
      supplierId: supplier.id!,
      supplierName: supplier.name,
      invoiceNumber,
      date: now,
      subtotal: total,
      tax: 0,
      total,
      paidAmount,
      paymentStatus,
      status: poForm.receiveImmediately ? 'RECEIVED' : 'ORDERED',
      paymentMethod: poForm.paymentMethod,
      notes: poForm.notes.trim() || undefined,
      createdBy: currentUser.id,
      createdAt: now,
      updatedAt: now,
    };

    const poItems: PurchaseItem[] = lines.map((l) => ({
      id: crypto.randomUUID(),
      companyId,
      purchaseId,
      productId: l.productId,
      productName: l.productName,
      quantity: l.quantity,
      costPrice: l.costPrice,
      totalPrice: roundEtb(l.quantity * l.costPrice),
      createdAt: now,
    }));

    await db.purchases.put(purchase);
    await db.purchaseItems.bulkPut(poItems);
    await syncWrite({ companyId, collection: 'purchases', docId: purchaseId, operation: 'CREATE', payload: purchase });
    for (const item of poItems) {
      await syncWrite({ companyId, collection: 'purchaseItems', docId: item.id!, operation: 'CREATE', payload: item });
    }

    const balanceDelta = roundEtb(total - paidAmount);
    if (balanceDelta > 0) {
      const nextBal = roundEtb((supplier.balance || 0) + balanceDelta);
      await db.suppliers.update(supplier.id!, { balance: nextBal, updatedAt: now });
      await syncWrite({ companyId, collection: 'suppliers', docId: supplier.id!, operation: 'UPDATE', payload: { balance: nextBal } });
    }

    if (paidAmount > 0) {
      const payId = crypto.randomUUID();
      const payRec = {
        id: payId,
        companyId,
        supplierId: supplier.id!,
        purchaseId,
        amount: paidAmount,
        paymentMethod: poForm.paymentMethod,
        date: now,
        notes: `Initial payment for ${invoiceNumber}`,
        recordedBy: currentUser.id,
        createdAt: now,
      };
      await db.supplierPayments.put(payRec);
      await syncWrite({ companyId, collection: 'supplierPayments', docId: payId, operation: 'CREATE', payload: payRec });
    }

    if (poForm.receiveImmediately) {
      await receiveGoodsIntoInventory(purchase, poItems);
    }

    await recordAuditLog({
      companyId,
      actor: currentUser,
      action: 'PURCHASE_CREATED',
      entityType: 'PURCHASE',
      entityId: purchaseId,
      summary: `Created ${invoiceNumber} from ${supplier.name} totaling ETB ${total.toFixed(2)} (${purchase.status})`,
    });

    setLines([]);
    setPoForm({ supplierId: '', invoiceNumber: '', paymentMethod: 'BANK', paidAmount: '0', receiveImmediately: true, notes: '' });
    setIsPoOpen(false);
    toast.success(`Purchase ${invoiceNumber} saved`);
  };

  const handleMarkReceived = async (purchase: Purchase) => {
    if (!currentUser || purchase.status === 'RECEIVED') return;
    const poItems = await db.purchaseItems.where('purchaseId').equals(purchase.id!).toArray();
    const now = new Date();
    await db.purchases.update(purchase.id!, { status: 'RECEIVED', updatedAt: now });
    await syncWrite({ companyId: purchase.companyId, collection: 'purchases', docId: purchase.id!, operation: 'UPDATE', payload: { status: 'RECEIVED' } });
    await receiveGoodsIntoInventory(purchase, poItems);
    await recordAuditLog({
      companyId: purchase.companyId,
      actor: currentUser,
      action: 'GOODS_RECEIVED',
      entityType: 'PURCHASE',
      entityId: purchase.id!,
      summary: `Marked ${purchase.invoiceNumber || purchase.id} as RECEIVED and updated stock`,
    });
    toast.success('Goods received and inventory updated');
  };

  const handleRecordSupplierPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentTarget || !currentUser) return;
    const amount = roundEtb(Number(payAmount));
    const remaining = roundEtb(paymentTarget.total - (paymentTarget.paidAmount || 0));
    if (amount <= 0 || amount > remaining) {
      return toast.error(`Enter an amount between 0.01 and ${remaining.toFixed(2)} ETB.`);
    }

    const now = new Date();
    const newPaid = roundEtb((paymentTarget.paidAmount || 0) + amount);
    const nextStatus: Purchase['paymentStatus'] = newPaid >= paymentTarget.total ? 'PAID' : 'PARTIAL';

    await db.purchases.update(paymentTarget.id!, { paidAmount: newPaid, paymentStatus: nextStatus, updatedAt: now });
    await syncWrite({
      companyId: paymentTarget.companyId,
      collection: 'purchases',
      docId: paymentTarget.id!,
      operation: 'UPDATE',
      payload: { paidAmount: newPaid, paymentStatus: nextStatus },
    });

    const sup = await db.suppliers.get(paymentTarget.supplierId);
    if (sup) {
      const nextSupBal = roundEtb(Math.max(0, (sup.balance || 0) - amount));
      await db.suppliers.update(sup.id!, { balance: nextSupBal, updatedAt: now });
      await syncWrite({ companyId: paymentTarget.companyId, collection: 'suppliers', docId: sup.id!, operation: 'UPDATE', payload: { balance: nextSupBal } });
    }

    const payId = crypto.randomUUID();
    const payRec = {
      id: payId,
      companyId: paymentTarget.companyId,
      supplierId: paymentTarget.supplierId,
      purchaseId: paymentTarget.id,
      amount,
      paymentMethod: payMethod,
      date: now,
      notes: `Payment for ${paymentTarget.invoiceNumber || paymentTarget.id?.slice(0, 8)}`,
      recordedBy: currentUser.id,
      createdAt: now,
    };
    await db.supplierPayments.put(payRec);
    await syncWrite({ companyId: paymentTarget.companyId, collection: 'supplierPayments', docId: payId, operation: 'CREATE', payload: payRec });

    try {
      const accounts = await ensureDefaultAccounts(paymentTarget.companyId);
      const apAcc = accounts.find((a) => a.code === '2000');
      const cashAcc = accounts.find((a) => a.code === (payMethod === 'CASH' ? '1000' : '1010'));
      if (apAcc && cashAcc) {
        await postJournalEntry({
          companyId: paymentTarget.companyId,
          description: `Supplier Payment ${paymentTarget.invoiceNumber} (${paymentTarget.supplierName})`,
          date: now,
          referenceId: payId,
          referenceType: 'PURCHASE',
          lines: [
            { accountId: apAcc.id!, accountCode: apAcc.code, accountName: apAcc.name, debit: amount, credit: 0 },
            { accountId: cashAcc.id!, accountCode: cashAcc.code, accountName: cashAcc.name, debit: 0, credit: amount },
          ],
          actorId: currentUser.id!,
        });
      }
    } catch (err) {
      console.warn('Supplier payment journal warning:', err);
    }

    await recordAuditLog({
      companyId: paymentTarget.companyId,
      actor: currentUser,
      action: 'SUPPLIER_PAYMENT_RECORDED',
      entityType: 'PURCHASE',
      entityId: paymentTarget.id!,
      summary: `Paid ETB ${amount.toFixed(2)} toward ${paymentTarget.invoiceNumber}`,
    });

    setPaymentTarget(null);
    setPayAmount('');
    toast.success('Supplier payment recorded');
  };

  const handleExportPdf = () => {
    if (!purchases?.length) return toast.error('No purchases to export.');
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text('ULEE ERP - Purchases & Suppliers Report', 14, 18);
    autoTable(doc, {
      startY: 26,
      head: [['Invoice #', 'Supplier', 'Date', 'Order Status', 'Payment', 'Paid', 'Total']],
      body: purchases.map((p) => [
        p.invoiceNumber || p.id?.slice(0, 8) || '-',
        p.supplierName || p.supplierId,
        safeFormatDate(p.date),
        p.status || 'RECEIVED',
        p.paymentStatus || 'PAID',
        formatEtb(p.paidAmount ?? 0),
        formatEtb(p.total),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8.5 },
    });
    setPdfExport(preparePdfExport(doc, 'purchases_ledger.pdf'));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Purchases & Suppliers</h1>
          <p className="text-muted-foreground">Manage purchase orders, goods receiving into inventory, and supplier payables.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadCsv(
                'purchases.csv',
                ['Invoice', 'Supplier', 'Date', 'Status', 'PaymentStatus', 'Paid', 'Total'],
                (purchases || []).map((p) => [
                  p.invoiceNumber || p.id,
                  p.supplierName || p.supplierId,
                  safeFormatDate(p.date),
                  p.status || 'RECEIVED',
                  p.paymentStatus || 'PAID',
                  p.paidAmount ?? 0,
                  p.total,
                ])
              )
            }
          >
            <Download className="mr-2 h-4 w-4" /> CSV
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportPdf}>
            <Download className="mr-2 h-4 w-4" /> PDF
          </Button>

          <Dialog open={isSupplierOpen} onOpenChange={setIsSupplierOpen}>
            <DialogTrigger render={<Button variant="outline" size="sm" className="gap-1.5" />}>
              <Plus className="h-4 w-4" /> Add Supplier
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Register Supplier</DialogTitle>
                <DialogDescription>Add a vendor for procurement and payable tracking.</DialogDescription>
              </DialogHeader>
              <form onSubmit={handleAddSupplier} className="space-y-4">
                <div className="grid gap-2">
                  <Label>Supplier Name</Label>
                  <Input value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-2">
                    <Label>Phone</Label>
                    <Input value={supplierForm.phone} onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })} />
                  </div>
                  <div className="grid gap-2">
                    <Label>Email</Label>
                    <Input type="email" value={supplierForm.email} onChange={(e) => setSupplierForm({ ...supplierForm, email: e.target.value })} />
                  </div>
                </div>
                <div className="grid gap-2">
                  <Label>Address</Label>
                  <Input value={supplierForm.address} onChange={(e) => setSupplierForm({ ...supplierForm, address: e.target.value })} />
                </div>
                <DialogFooter>
                  <Button type="submit">Save Supplier</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog open={isPoOpen} onOpenChange={setIsPoOpen}>
            <DialogTrigger render={<Button size="sm" className="gap-1.5" />}>
              <Plus className="h-4 w-4" /> New Purchase Order
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>Create Purchase Order</DialogTitle>
                <DialogDescription>Select supplier and items. Receiving updates inventory and double-entry ledger automatically.</DialogDescription>
              </DialogHeader>
              <form onSubmit={handleCreatePurchase} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label>Supplier</Label>
                    <select
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={poForm.supplierId}
                      onChange={(e) => setPoForm({ ...poForm, supplierId: e.target.value })}
                      required
                    >
                      <option value="">Select supplier...</option>
                      {(suppliers || []).map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Supplier Invoice #</Label>
                    <Input
                      placeholder="Auto-generated if empty"
                      value={poForm.invoiceNumber}
                      onChange={(e) => setPoForm({ ...poForm, invoiceNumber: e.target.value })}
                    />
                  </div>
                </div>

                <div className="rounded-lg border p-3 space-y-3 bg-muted/20">
                  <Label className="text-xs uppercase text-muted-foreground">Add Product Line</Label>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <select
                      className="sm:col-span-2 h-9 rounded-md border bg-background px-2 text-sm"
                      value={lineInput.productId}
                      onChange={(e) => {
                        const prod = products?.find((p) => p.id === e.target.value);
                        setLineInput({ ...lineInput, productId: e.target.value, costPrice: prod ? String(prod.costPrice) : '' });
                      }}
                    >
                      <option value="">Choose product...</option>
                      {(products || []).map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.quantity} {p.unit})</option>
                      ))}
                    </select>
                    <Input
                      type="number"
                      min="1"
                      placeholder="Qty"
                      value={lineInput.quantity}
                      onChange={(e) => setLineInput({ ...lineInput, quantity: e.target.value })}
                    />
                    <div className="flex gap-1">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="Unit Cost"
                        value={lineInput.costPrice}
                        onChange={(e) => setLineInput({ ...lineInput, costPrice: e.target.value })}
                      />
                      <Button type="button" variant="secondary" onClick={handleAddLine}>Add</Button>
                    </div>
                  </div>
                  {lines.length > 0 && (
                    <div className="space-y-1 pt-2 border-t text-xs">
                      {lines.map((l, idx) => (
                        <div key={`${l.productId}-${idx}`} className="flex items-center justify-between">
                          <span>{l.productName} × {l.quantity} @ {formatCurrency(l.costPrice)}</span>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold tabular-nums">{formatCurrency(l.quantity * l.costPrice)}</span>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-6 w-6 text-destructive"
                              onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))}
                      <div className="flex justify-between font-bold text-sm pt-2 border-t">
                        <span>Total Order Value</span>
                        <span className="tabular-nums">{formatCurrency(poSubtotal)}</span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="grid gap-1.5">
                    <Label>Payment Method</Label>
                    <select
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={poForm.paymentMethod}
                      onChange={(e) => setPoForm({ ...poForm, paymentMethod: e.target.value as any })}
                    >
                      <option value="BANK">Bank Transfer</option>
                      <option value="CASH">Cash</option>
                      <option value="MOBILE">Mobile Money</option>
                    </select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Initial Paid Amount (ETB)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      max={poSubtotal}
                      value={poForm.paidAmount}
                      onChange={(e) => setPoForm({ ...poForm, paidAmount: e.target.value })}
                    />
                  </div>
                  <div className="flex items-end pb-2 gap-2">
                    <input
                      id="receiveNow"
                      type="checkbox"
                      checked={poForm.receiveImmediately}
                      onChange={(e) => setPoForm({ ...poForm, receiveImmediately: e.target.checked })}
                    />
                    <Label htmlFor="receiveNow" className="text-xs">Receive Goods Immediately</Label>
                  </div>
                </div>

                <DialogFooter>
                  <Button type="submit">Save Purchase Order</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <Tabs defaultValue="orders" className="space-y-4">
        <TabsList>
          <TabsTrigger value="orders">Purchase Orders ({purchases?.length || 0})</TabsTrigger>
          <TabsTrigger value="suppliers">Suppliers ({suppliers?.length || 0})</TabsTrigger>
          <TabsTrigger value="payments">Supplier Payments ({supplierPayments?.length || 0})</TabsTrigger>
        </TabsList>

        <TabsContent value="orders">
          <Card>
            <CardContent className="pt-6 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Invoice #</TableHead>
                    <TableHead>Supplier</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Goods Status</TableHead>
                    <TableHead>Payment</TableHead>
                    <TableHead className="text-right">Paid / Total</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(purchases || []).map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-mono text-xs">{p.invoiceNumber || p.id?.slice(0, 8)}</TableCell>
                      <TableCell className="font-medium">{p.supplierName || p.supplierId}</TableCell>
                      <TableCell className="text-xs">{safeFormatDate(p.date)}</TableCell>
                      <TableCell>
                        <Badge variant={p.status === 'RECEIVED' ? 'secondary' : 'outline'}>{p.status || 'RECEIVED'}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={p.paymentStatus === 'UNPAID' ? 'destructive' : 'outline'}>
                          {p.paymentStatus || 'PAID'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-xs">
                        {formatCurrency(p.paidAmount ?? 0)} / <span className="font-bold">{formatCurrency(p.total)}</span>
                      </TableCell>
                      <TableCell className="text-right space-x-1">
                        {p.status !== 'RECEIVED' && (
                          <Button size="sm" variant="outline" onClick={() => handleMarkReceived(p)} className="gap-1">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Receive
                          </Button>
                        )}
                        {(p.paidAmount ?? 0) < p.total && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setPaymentTarget(p);
                              setPayAmount(String(roundEtb(p.total - (p.paidAmount || 0))));
                            }}
                            className="gap-1"
                          >
                            <CreditCard className="h-3.5 w-3.5" /> Pay
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {(!purchases || purchases.length === 0) && (
                    <TableRow><TableCell colSpan={7} className="text-center h-24 text-muted-foreground">No purchase orders recorded yet.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="suppliers">
          <Card>
            <CardContent className="pt-6 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Supplier</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead className="text-right">Payable Balance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(suppliers || []).map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-medium flex items-center gap-2"><Truck className="h-4 w-4 text-muted-foreground" /> {s.name}</TableCell>
                      <TableCell className="text-xs">{s.phone || '-'}</TableCell>
                      <TableCell className="text-xs">{s.email || '-'}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatCurrency(s.balance || 0)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="payments">
          <Card>
            <CardContent className="pt-6 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(supplierPayments || []).map((sp) => (
                    <TableRow key={sp.id}>
                      <TableCell className="text-xs">{safeFormatDate(sp.date, 'MMM dd, yyyy HH:mm')}</TableCell>
                      <TableCell><Badge variant="outline">{sp.paymentMethod}</Badge></TableCell>
                      <TableCell className="text-xs text-muted-foreground">{sp.notes || '-'}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatCurrency(sp.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={Boolean(paymentTarget)} onOpenChange={(open) => !open && setPaymentTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Supplier Payment</DialogTitle>
            <DialogDescription>
              Invoice {paymentTarget?.invoiceNumber} · Remaining balance: {formatCurrency(roundEtb((paymentTarget?.total || 0) - (paymentTarget?.paidAmount || 0)))}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRecordSupplierPayment} className="space-y-4">
            <div className="grid gap-2">
              <Label>Payment Amount (ETB)</Label>
              <Input type="number" step="0.01" min="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required />
            </div>
            <div className="grid gap-2">
              <Label>Method</Label>
              <select className="h-9 rounded-md border bg-background px-3 text-sm" value={payMethod} onChange={(e) => setPayMethod(e.target.value as any)}>
                <option value="BANK">Bank Transfer</option>
                <option value="CASH">Cash</option>
                <option value="MOBILE">Mobile Money</option>
              </select>
            </div>
            <DialogFooter>
              <Button type="submit">Confirm Payment</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
