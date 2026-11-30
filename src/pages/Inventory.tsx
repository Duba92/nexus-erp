import React, { useMemo, useState } from 'react';
import { db, roundEtb, type Product, type StockMovement } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import { cn } from '@/src/lib/utils';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import {
  Plus,
  Search,
  Package,
  Pencil,
  Trash2,
  AlertTriangle,
  Download,
  ArrowUpDown,
  FileSpreadsheet,
  History,
  Tag,
} from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Badge } from '@/src/components/ui/badge';
import { useTranslation } from '@/src/lib/i18n';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { formatEtb, preparePdfExport, safeFormatDate, safeNumber, type PdfExportPayload } from '@/src/lib/pdf';
import { downloadCsv } from '@/src/lib/csv';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';

export default function Inventory() {
  const { currentUser, currentCompany } = useAuthStore();
  const { t, formatCurrency } = useTranslation();

  const products = useLiveQuery(async () => {
    if (!currentUser) return [];
    if (currentUser.role === 'SUPER_ADMIN') return db.products.toArray();
    return currentCompany ? db.products.where('companyId').equals(currentCompany.id!).toArray() : [];
  }, [currentCompany?.id, currentUser?.role]);

  const categories = useLiveQuery(async () => {
    if (!currentCompany) return [];
    return db.categories.where('companyId').equals(currentCompany.id!).toArray();
  }, [currentCompany?.id]);

  const suppliers = useLiveQuery(async () => {
    if (!currentCompany) return [];
    return db.suppliers.where('companyId').equals(currentCompany.id!).toArray();
  }, [currentCompany?.id]);

  const movements = useLiveQuery(async () => {
    if (!currentCompany) return [];
    const list = await db.stockMovements.where('companyId').equals(currentCompany.id!).toArray();
    return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [currentCompany?.id]);

  const allCompanies = useLiveQuery(() => db.companies.toArray());

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isCatOpen, setIsCatOpen] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustDelta, setAdjustDelta] = useState<string>('');
  const [adjustReason, setAdjustReason] = useState<string>('Stock count / receiving');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'oos'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const filteredProducts = useMemo(() => {
    return (products || []).filter((p) => {
      const matchesSearch =
        p.name.toLowerCase().includes(search.toLowerCase()) ||
        (p.sku || '').toLowerCase().includes(search.toLowerCase());
      const matchesStock =
        stockFilter === 'all'
          ? true
          : stockFilter === 'low'
          ? p.quantity <= p.lowStockThreshold && p.quantity > 0
          : p.quantity <= 0;
      const matchesCategory = categoryFilter === 'all' || p.categoryId === categoryFilter;
      return matchesSearch && matchesStock && matchesCategory;
    });
  }, [products, search, stockFilter, categoryFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / pageSize));
  const pagedProducts = filteredProducts.slice((page - 1) * pageSize, page * pageSize);

  const handleDownloadPDF = () => {
    if (!filteredProducts.length) {
      toast.error('No inventory products to download.');
      return;
    }

    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text('Ulee ERP - Inventory Report', 14, 20);
    doc.setFontSize(10);
    doc.text(`Generated on: ${format(new Date(), 'yyyy-MM-dd HH:mm')}`, 14, 28);
    if (currentCompany?.name) doc.text(`Company: ${currentCompany.name}`, 14, 34);

    autoTable(doc, {
      startY: 40,
      head: [['SKU / ID', 'Name', 'Qty', 'Unit', 'Cost (ETB)', 'Selling (ETB)', 'Valuation (ETB)']],
      body: filteredProducts.map((p) => [
        p.sku || p.id?.slice(0, 8) || '-',
        p.name,
        String(safeNumber(p.quantity)),
        p.unit || 'pcs',
        formatEtb(p.costPrice),
        formatEtb(p.sellingPrice || p.costPrice),
        formatEtb(roundEtb(p.costPrice * p.quantity)),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59] },
      styles: { fontSize: 8.5 },
    });

    setPdfExport(preparePdfExport(doc, `inventory_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`));
    toast.success('Inventory PDF ready.');
  };

  const handleDownloadCSV = () => {
    if (!filteredProducts.length) {
      toast.error('No inventory products to export.');
      return;
    }
    downloadCsv(
      `inventory_${format(new Date(), 'yyyy-MM-dd')}.csv`,
      ['ID', 'SKU', 'Name', 'Category', 'Quantity', 'Unit', 'Low Stock Alert', 'Cost Price', 'Selling Price', 'Valuation'],
      filteredProducts.map((p) => [
        p.id,
        p.sku || '',
        p.name,
        categories?.find((c) => c.id === p.categoryId)?.name || '',
        p.quantity,
        p.unit,
        p.lowStockThreshold,
        p.costPrice,
        p.sellingPrice,
        roundEtb(p.costPrice * p.quantity),
      ])
    );
    toast.success('Inventory CSV downloaded.');
  };

  const handleAddCategory = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!currentCompany) return;
    const fd = new FormData(e.currentTarget);
    const name = (fd.get('name') as string).trim();
    if (!name) return;
    const id = crypto.randomUUID();
    const cat = { id, companyId: currentCompany.id!, name, createdAt: new Date() };
    await db.categories.add(cat);
    const status = await syncWrite({ companyId: currentCompany.id!, collection: 'categories', docId: id, operation: 'CREATE', payload: cat });
    toast.success(status === 'synced' ? 'Category created.' : 'Saved offline — queued for sync.');
    setIsCatOpen(false);
  };

  const handleAddProduct = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting || !currentCompany || !currentUser) return;

    const formData = new FormData(e.currentTarget);
    const name = (formData.get('name') as string).trim();
    const sku = (formData.get('sku') as string)?.trim() || undefined;
    const categoryId = (formData.get('categoryId') as string) || undefined;
    const supplierId = (formData.get('supplierId') as string) || undefined;
    const quantity = Math.max(0, parseInt(formData.get('quantity') as string) || 0);
    const lowStockThreshold = Math.max(0, parseInt(formData.get('lowStockThreshold') as string) || 5);
    const costPrice = roundEtb(Math.max(0, parseFloat(formData.get('costPrice') as string) || 0));
    const sellingPrice = roundEtb(Math.max(0, parseFloat(formData.get('sellingPrice') as string) || costPrice));
    const unit = ((formData.get('unit') as string) || 'pcs').trim();

    if (!name) {
      toast.error('Product name is required');
      return;
    }

    setIsSubmitting(true);
    try {
      const productId = crypto.randomUUID();
      const now = new Date();
      const productData: Product = {
        id: productId,
        companyId: currentCompany.id!,
        name,
        sku,
        categoryId: categoryId === 'none' ? undefined : categoryId,
        supplierId: supplierId === 'none' ? undefined : supplierId,
        quantity,
        lowStockThreshold,
        costPrice,
        sellingPrice,
        unit,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      const initialMv: StockMovement = {
        id: crypto.randomUUID(),
        companyId: currentCompany.id!,
        productId,
        productName: name,
        type: 'INITIAL',
        quantityDelta: quantity,
        previousQty: 0,
        newQty: quantity,
        actorId: currentUser.id!,
        actorName: currentUser.fullName,
        reason: 'Initial product creation',
        createdAt: now,
      };

      await db.products.add(productData);
      await db.stockMovements.add(initialMv);

      const syncStatus = await syncWrite({
        companyId: currentCompany.id!,
        collection: 'products',
        docId: productId,
        operation: 'CREATE',
        payload: productData,
      });
      await syncWrite({
        companyId: currentCompany.id!,
        collection: 'stockMovements',
        docId: initialMv.id!,
        operation: 'CREATE',
        payload: initialMv,
      });

      await recordAuditLog({
        companyId: currentCompany.id!,
        actor: currentUser,
        action: 'PRODUCT_CREATED',
        entityType: 'PRODUCT',
        entityId: productId,
        summary: `Added product "${name}" (${quantity} ${unit} @ ETB ${costPrice})`,
      });

      toast.success(syncStatus === 'synced' ? 'Product added.' : 'Saved offline — queued for sync.');
      setIsAddOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add product');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateProduct = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting || !editingProduct || !currentCompany || !currentUser) return;

    const formData = new FormData(e.currentTarget);
    const name = (formData.get('name') as string).trim();
    const sku = (formData.get('sku') as string)?.trim() || undefined;
    const categoryId = (formData.get('categoryId') as string) || undefined;
    const lowStockThreshold = Math.max(0, parseInt(formData.get('lowStockThreshold') as string) || 5);
    const costPrice = roundEtb(Math.max(0, parseFloat(formData.get('costPrice') as string) || 0));
    const sellingPrice = roundEtb(Math.max(0, parseFloat(formData.get('sellingPrice') as string) || costPrice));
    const unit = ((formData.get('unit') as string) || 'pcs').trim();

    setIsSubmitting(true);
    try {
      const updatedFields = {
        name,
        sku,
        categoryId: categoryId === 'none' ? undefined : categoryId,
        lowStockThreshold,
        costPrice,
        sellingPrice,
        unit,
        updatedAt: new Date(),
        version: (editingProduct.version || 1) + 1,
      };
      await db.products.update(editingProduct.id!, updatedFields);

      const syncStatus = await syncWrite({
        companyId: editingProduct.companyId,
        collection: 'products',
        docId: editingProduct.id!,
        operation: 'UPDATE',
        payload: { ...editingProduct, ...updatedFields },
      });

      await recordAuditLog({
        companyId: editingProduct.companyId,
        actor: currentUser,
        action: 'PRODUCT_UPDATED',
        entityType: 'PRODUCT',
        entityId: editingProduct.id!,
        summary: `Updated product "${name}"`,
      });

      toast.success(syncStatus === 'synced' ? 'Product updated.' : 'Saved offline — queued for sync.');
      setIsEditOpen(false);
      setEditingProduct(null);
    } catch (_err) {
      toast.error('Failed to update product');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStockAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget || !currentCompany || !currentUser) return;
    const delta = parseInt(adjustDelta, 10);
    if (!Number.isFinite(delta) || delta === 0) {
      toast.error('Enter a non-zero adjustment quantity (+ to add, - to deduct).');
      return;
    }

    const previousQty = adjustTarget.quantity;
    const newQty = previousQty + delta;
    if (newQty < 0) {
      toast.error(`Cannot reduce stock below 0 (current: ${previousQty}).`);
      return;
    }

    const now = new Date();
    const mv: StockMovement = {
      id: crypto.randomUUID(),
      companyId: adjustTarget.companyId,
      productId: adjustTarget.id!,
      productName: adjustTarget.name,
      type: delta > 0 ? 'PURCHASE' : 'ADJUSTMENT',
      quantityDelta: delta,
      previousQty,
      newQty,
      actorId: currentUser.id!,
      actorName: currentUser.fullName,
      reason: adjustReason.trim() || 'Manual stock adjustment',
      createdAt: now,
    };

    await db.transaction('rw', [db.products, db.stockMovements], async () => {
      await db.products.update(adjustTarget.id!, {
        quantity: newQty,
        updatedAt: now,
        version: (adjustTarget.version || 1) + 1,
      });
      await db.stockMovements.add(mv);
    });

    await syncWrite({
      companyId: adjustTarget.companyId,
      collection: 'products',
      docId: adjustTarget.id!,
      operation: 'UPDATE',
      payload: { ...adjustTarget, quantity: newQty, updatedAt: now },
    });
    await syncWrite({
      companyId: adjustTarget.companyId,
      collection: 'stockMovements',
      docId: mv.id!,
      operation: 'CREATE',
      payload: mv,
    });

    await recordAuditLog({
      companyId: adjustTarget.companyId,
      actor: currentUser,
      action: 'STOCK_ADJUSTED',
      entityType: 'PRODUCT',
      entityId: adjustTarget.id!,
      summary: `Adjusted "${adjustTarget.name}" stock by ${delta > 0 ? `+${delta}` : delta} (${previousQty} -> ${newQty})`,
    });

    toast.success(`Stock updated: ${previousQty} → ${newQty} ${adjustTarget.unit}`);
    setAdjustTarget(null);
    setAdjustDelta('');
  };

  const handleDelete = async (product: Product) => {
    if (!currentUser) return;
    if (!confirm(`Delete "${product.name}"?`)) return;
    await db.products.delete(product.id!);
    const syncStatus = await syncWrite({
      companyId: product.companyId,
      collection: 'products',
      docId: product.id!,
      operation: 'DELETE',
    });
    await recordAuditLog({
      companyId: product.companyId,
      actor: currentUser,
      action: 'PRODUCT_DELETED',
      entityType: 'PRODUCT',
      entityId: product.id!,
      summary: `Deleted product "${product.name}"`,
    });
    toast.success(syncStatus === 'synced' ? 'Product deleted.' : 'Deletion queued for sync.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{t('inventory')}</h1>
          <p className="text-muted-foreground">Stock valuation, low-stock alerts, and audit movements.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={handleDownloadCSV}>
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" onClick={handleDownloadPDF}>
            <Download className="mr-2 h-4 w-4" />
            PDF
          </Button>
          <Dialog open={isCatOpen} onOpenChange={setIsCatOpen}>
            <DialogTrigger render={<Button variant="outline" />}>
              <Tag className="mr-2 h-4 w-4" />
              Category
            </DialogTrigger>
            <DialogContent className="sm:max-w-[380px]">
              <form onSubmit={handleAddCategory}>
                <DialogHeader>
                  <DialogTitle>Add Category</DialogTitle>
                </DialogHeader>
                <div className="py-4 space-y-2">
                  <Label htmlFor="cat-name">Category Name</Label>
                  <Input id="cat-name" name="name" required />
                </div>
                <DialogFooter>
                  <Button type="submit">Save Category</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
          <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
            <DialogTrigger render={<Button />}>
              <Plus className="mr-2 h-4 w-4" />
              {t('add_product')}
            </DialogTrigger>
            <DialogContent className="sm:max-w-[525px]">
              <form onSubmit={handleAddProduct}>
                <DialogHeader>
                  <DialogTitle>{t('add_product')}</DialogTitle>
                  <DialogDescription>Add an item with cost and selling prices.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4 sm:grid-cols-2">
                  <div className="grid gap-2 sm:col-span-2">
                    <Label htmlFor="name">{t('name')}</Label>
                    <Input id="name" name="name" required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="sku">SKU / Barcode</Label>
                    <Input id="sku" name="sku" placeholder="Optional" />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="unit">Unit</Label>
                    <Input id="unit" name="unit" defaultValue="pcs" />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="categoryId">Category</Label>
                    <Select name="categoryId" defaultValue="none">
                      <SelectTrigger>
                        <SelectValue placeholder="Category" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Uncategorized</SelectItem>
                        {categories?.map((c) => (
                          <SelectItem key={c.id} value={c.id!}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="supplierId">Supplier</Label>
                    <Select name="supplierId" defaultValue="none">
                      <SelectTrigger>
                        <SelectValue placeholder="Supplier" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None</SelectItem>
                        {suppliers?.map((s) => (
                          <SelectItem key={s.id} value={s.id!}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="quantity">Initial Quantity</Label>
                    <Input id="quantity" name="quantity" type="number" min={0} defaultValue="0" required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="lowStockThreshold">Low Stock Alert</Label>
                    <Input id="lowStockThreshold" name="lowStockThreshold" type="number" min={0} defaultValue="5" required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="costPrice">Cost Price (ETB)</Label>
                    <Input id="costPrice" name="costPrice" type="number" step="0.01" min={0} required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="sellingPrice">Selling Price (ETB)</Label>
                    <Input id="sellingPrice" name="sellingPrice" type="number" step="0.01" min={0} required />
                  </div>
                </div>
                <DialogFooter>
                  <Button type="submit" disabled={isSubmitting}>
                    {isSubmitting ? 'Saving...' : t('add_product')}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Total Products</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{products?.length || 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Inventory Cost Valuation</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-primary tabular-nums">
              {formatCurrency(products?.reduce((acc, p) => acc + p.costPrice * p.quantity, 0) || 0)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Low Stock Items</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-amber-500 tabular-nums">
              {products?.filter((p) => p.quantity <= p.lowStockThreshold && p.quantity > 0).length || 0}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Out of Stock</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive tabular-nums">
              {products?.filter((p) => p.quantity <= 0).length || 0}
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="products" className="space-y-4">
        <TabsList>
          <TabsTrigger value="products" className="gap-2">
            <Package className="h-4 w-4" />
            Products
          </TabsTrigger>
          <TabsTrigger value="movements" className="gap-2">
            <History className="h-4 w-4" />
            Stock Movements ({movements?.length || 0})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="products">
          <Card>
            <CardHeader>
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search name or SKU..."
                    className="pl-10"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
                <Select value={stockFilter} onValueChange={(v: any) => { setStockFilter(v); setPage(1); }}>
                  <SelectTrigger className="w-full sm:w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Stock Levels</SelectItem>
                    <SelectItem value="low">Low Stock Only</SelectItem>
                    <SelectItem value="oos">Out of Stock</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={categoryFilter} onValueChange={(v) => { setCategoryFilter(v || 'all'); setPage(1); }}>
                  <SelectTrigger className="w-full sm:w-44">
                    <SelectValue placeholder="All Categories" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Categories</SelectItem>
                    {categories?.map((c) => (
                      <SelectItem key={c.id} value={c.id!}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    {currentUser?.role === 'SUPER_ADMIN' && <TableHead>Company</TableHead>}
                    <TableHead>Stock</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                    <TableHead className="text-right">Sell Price</TableHead>
                    <TableHead className="text-right">Valuation</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedProducts.length > 0 ? (
                    <>
                      {pagedProducts.map((p) => {
                        const isLowStock = p.quantity <= p.lowStockThreshold;
                        return (
                          <TableRow key={p.id}>
                            <TableCell className="font-medium">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span>{p.name}</span>
                                  {p.sku && <Badge variant="outline" className="text-[10px] font-mono">{p.sku}</Badge>}
                                </div>
                                {p.categoryId && (
                                  <span className="text-xs text-muted-foreground">
                                    {categories?.find((c) => c.id === p.categoryId)?.name}
                                  </span>
                                )}
                              </div>
                            </TableCell>
                            {currentUser?.role === 'SUPER_ADMIN' && (
                              <TableCell className="text-xs">
                                {allCompanies?.find((c) => c.id === p.companyId)?.name || 'N/A'}
                              </TableCell>
                            )}
                            <TableCell>
                              <div className="flex items-center gap-1.5 tabular-nums">
                                <span
                                  className={cn(
                                    'font-bold',
                                    p.quantity <= 0
                                      ? 'text-destructive'
                                      : isLowStock
                                      ? 'text-amber-500'
                                      : 'text-foreground'
                                  )}
                                >
                                  {p.quantity} {p.unit}
                                </span>
                                {isLowStock && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
                              </div>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{formatCurrency(p.costPrice)}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatCurrency(p.sellingPrice || p.costPrice)}</TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">
                              {formatCurrency(p.costPrice * p.quantity)}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Adjust Stock"
                                onClick={() => setAdjustTarget(p)}
                              >
                                <ArrowUpDown className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                  setEditingProduct(p);
                                  setIsEditOpen(true);
                                }}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-destructive hover:text-destructive"
                                onClick={() => handleDelete(p)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </>
                  ) : (
                    <TableRow>
                      <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                        No products match your filter.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>

              {totalPages > 1 && (
                <div className="flex items-center justify-between pt-4 text-xs text-muted-foreground">
                  <span>
                    Page {page} of {totalPages} ({filteredProducts.length} items)
                  </span>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                      Previous
                    </Button>
                    <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="movements">
          <Card>
            <CardHeader>
              <CardTitle>Stock Movement Audit History</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Change</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead>Actor</TableHead>
                    <TableHead>Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {movements?.slice(0, 50).map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="text-xs tabular-nums">
                        {safeFormatDate(m.createdAt, 'yyyy-MM-dd HH:mm')}
                      </TableCell>
                      <TableCell className="font-medium text-xs">{m.productName || m.productId}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px]">
                          {m.type}
                        </Badge>
                      </TableCell>
                      <TableCell
                        className={cn(
                          'text-right font-bold tabular-nums',
                          m.quantityDelta >= 0 ? 'text-emerald-600' : 'text-destructive'
                        )}
                      >
                        {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-xs">
                        {m.previousQty} → {m.newQty}
                      </TableCell>
                      <TableCell className="text-xs">{m.actorName || m.actorId}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{m.reason || '-'}</TableCell>
                    </TableRow>
                  ))}
                  {(!movements || movements.length === 0) && (
                    <TableRow>
                      <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                        No stock movements recorded yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Edit Product Dialog */}
      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="sm:max-w-[525px]">
          {editingProduct && (
            <form onSubmit={handleUpdateProduct}>
              <DialogHeader>
                <DialogTitle>Edit Product</DialogTitle>
                <DialogDescription>
                  Update product metadata and pricing. Use Stock Adjustment for quantity changes.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4 sm:grid-cols-2">
                <div className="grid gap-2 sm:col-span-2">
                  <Label htmlFor="edit-name">{t('name')}</Label>
                  <Input id="edit-name" name="name" defaultValue={editingProduct.name} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-sku">SKU</Label>
                  <Input id="edit-sku" name="sku" defaultValue={editingProduct.sku} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-unit">Unit</Label>
                  <Input id="edit-unit" name="unit" defaultValue={editingProduct.unit} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-categoryId">Category</Label>
                  <Select name="categoryId" defaultValue={editingProduct.categoryId || 'none'}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Uncategorized</SelectItem>
                      {categories?.map((c) => (
                        <SelectItem key={c.id} value={c.id!}>
                          {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-lowStockThreshold">Low Stock Alert</Label>
                  <Input
                    id="edit-lowStockThreshold"
                    name="lowStockThreshold"
                    type="number"
                    min={0}
                    defaultValue={editingProduct.lowStockThreshold}
                    required
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-costPrice">Cost Price (ETB)</Label>
                  <Input
                    id="edit-costPrice"
                    name="costPrice"
                    type="number"
                    step="0.01"
                    min={0}
                    defaultValue={editingProduct.costPrice}
                    required
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-sellingPrice">Selling Price (ETB)</Label>
                  <Input
                    id="edit-sellingPrice"
                    name="sellingPrice"
                    type="number"
                    step="0.01"
                    min={0}
                    defaultValue={editingProduct.sellingPrice || editingProduct.costPrice}
                    required
                  />
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Saving...' : 'Update Product'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Adjust Stock Dialog */}
      <Dialog open={Boolean(adjustTarget)} onOpenChange={(o) => !o && setAdjustTarget(null)}>
        <DialogContent className="sm:max-w-[400px]">
          <form onSubmit={handleStockAdjustment}>
            <DialogHeader>
              <DialogTitle>Adjust Stock: {adjustTarget?.name}</DialogTitle>
              <DialogDescription>
                Current balance: {adjustTarget?.quantity} {adjustTarget?.unit}. Enter positive to receive stock or negative for shrinkage/damage.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label htmlFor="adjust-delta">Quantity Change (+/-)</Label>
                <Input
                  id="adjust-delta"
                  type="number"
                  placeholder="e.g., 10 or -2"
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="adjust-reason">Reason</Label>
                <Input
                  id="adjust-reason"
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  required
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAdjustTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Apply Adjustment</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
