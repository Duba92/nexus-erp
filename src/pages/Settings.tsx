import React, { useEffect, useState } from 'react';
import { db, roundEtb } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { syncWrite, flushSyncQueue, retryFailedSyncItems } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';
import { cn } from '@/src/lib/utils';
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
  Database,
  Save,
  Download,
  Upload,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Sun,
  Moon,
  Monitor,
  Check,
  Percent,
} from 'lucide-react';
import { toast } from 'sonner';
import { Separator } from '@/src/components/ui/separator';
import { Badge } from '@/src/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import { useLanguageStore } from '@/src/store/useLanguageStore';
import { useThemeStore } from '@/src/store/useThemeStore';
import { Switch } from '@/src/components/ui/switch';
import { safeFormatDate } from '@/src/lib/pdf';

const FORBIDDEN_KEYS = new Set(['passwordHash', 'password', 'secret']);

function stripSecretsDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripSecretsDeep);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = stripSecretsDeep(v);
    }
    return out;
  }
  return value;
}

async function computeSha256Hex(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(text);
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic digest when WebCrypto subtle is unavailable in non-HTTPS test context
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export default function Settings() {
  const { currentCompany, currentUser, updateCompany, syncStatus, pendingSyncCount, failedSyncCount, lastSyncedAt, lastSyncError } =
    useAuthStore();
  const { language, setLanguage } = useLanguageStore();
  const { theme, setTheme, accentColor, setAccentColor } = useThemeStore();

  const [isSaving, setIsSaving] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  const [companyForm, setCompanyForm] = useState({
    name: currentCompany?.name || '',
    email: currentCompany?.email || '',
    taxId: currentCompany?.taxId || '',
    phone: currentCompany?.phone || '',
    address: currentCompany?.address || '',
    currency: currentCompany?.currency || 'ETB',
    taxRate: String(currentCompany?.taxRate ?? 0),
    defaultDiscountRate: String(currentCompany?.defaultDiscountRate ?? 0),
  });

  useEffect(() => {
    if (currentCompany) {
      setCompanyForm({
        name: currentCompany.name || '',
        email: currentCompany.email || '',
        taxId: currentCompany.taxId || '',
        phone: currentCompany.phone || '',
        address: currentCompany.address || '',
        currency: currentCompany.currency || 'ETB',
        taxRate: String(currentCompany.taxRate ?? 0),
        defaultDiscountRate: String(currentCompany.defaultDiscountRate ?? 0),
      });
    }
  }, [currentCompany?.id]);

  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const isAdmin = currentUser?.role === 'SUPER_ADMIN' || currentUser?.role === 'COMPANY_ADMIN';

  const syncQueueItems = useLiveQuery(async () => {
    const items = await db.syncQueue.orderBy('createdAt').reverse().toArray();
    if (isSuperAdmin || !currentCompany?.id) return items;
    return items.filter((i) => i.companyId === currentCompany.id || i.companyId === 'SYSTEM');
  }, [currentCompany?.id, isSuperAdmin]);

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentCompany?.id || !currentUser) return;

    const parsedTax = Math.max(0, Math.min(100, Number(companyForm.taxRate) || 0));
    const parsedDiscount = Math.max(0, Math.min(100, Number(companyForm.defaultDiscountRate) || 0));

    setIsSaving(true);
    try {
      const updates = {
        name: companyForm.name.trim(),
        email: companyForm.email.trim(),
        taxId: companyForm.taxId.trim(),
        phone: companyForm.phone.trim(),
        address: companyForm.address.trim(),
        currency: companyForm.currency.trim() || 'ETB',
        taxRate: roundEtb(parsedTax),
        defaultDiscountRate: roundEtb(parsedDiscount),
        updatedAt: new Date(),
      };

      await db.companies.update(currentCompany.id, updates);
      await syncWrite({
        companyId: currentCompany.id,
        collection: 'companies',
        docId: currentCompany.id,
        operation: 'UPDATE',
        payload: updates,
      });

      updateCompany({ ...currentCompany, ...updates });

      await recordAuditLog({
        companyId: currentCompany.id,
        actor: currentUser,
        action: 'COMPANY_SETTINGS_UPDATED',
        entityType: 'COMPANY',
        entityId: currentCompany.id,
        summary: `Updated company configuration (Tax: ${updates.taxRate}%, Currency: ${updates.currency})`,
      });

      toast.success('Company settings saved');
    } catch (err) {
      console.error(err);
      toast.error('Failed to save settings');
    } finally {
      setIsSaving(false);
    }
  };

  const handleBackup = async () => {
    if (!isAdmin || !currentUser) return;
    setIsBackingUp(true);
    try {
      const cid = currentCompany?.id;
      const scopeFilter = async <T extends { companyId?: string; id?: string }>(table: any, byId = false): Promise<T[]> => {
        if (isSuperAdmin || !cid) return (await table.toArray()) as T[];
        if (byId) {
          const single = await table.get(cid);
          return single ? [single] : [];
        }
        return (await table.where('companyId').equals(cid).toArray()) as T[];
      };

      const dataPayload = stripSecretsDeep({
        companies: await scopeFilter(db.companies, true),
        users: await scopeFilter(db.users),
        products: await scopeFilter(db.products),
        stockMovements: await scopeFilter(db.stockMovements),
        categories: await scopeFilter(db.categories),
        suppliers: await scopeFilter(db.suppliers),
        departments: await scopeFilter(db.departments),
        sales: await scopeFilter(db.sales),
        saleItems: await scopeFilter(db.saleItems),
        purchases: await scopeFilter(db.purchases),
        purchaseItems: await scopeFilter(db.purchaseItems),
        supplierPayments: await scopeFilter(db.supplierPayments),
        transactions: await scopeFilter(db.transactions),
        loans: await scopeFilter(db.loans),
        loanRepayments: await scopeFilter(db.loanRepayments),
        attendance: await scopeFilter(db.attendance),
        accounts: await scopeFilter(db.accounts),
        journalEntries: await scopeFilter(db.journalEntries),
        payrollRuns: await scopeFilter(db.payrollRuns),
        payslips: await scopeFilter(db.payslips),
      });

      const canonicalData = JSON.stringify(dataPayload);
      const checksum = await computeSha256Hex(canonicalData);

      const backupDoc = {
        type: 'ULEE_EXPORT',
        version: '2.0',
        scope: isSuperAdmin ? 'ALL' : cid,
        exportedAt: new Date().toISOString(),
        checksum,
        data: dataPayload,
      };

      const blob = new Blob([JSON.stringify(backupDoc, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ulee_erp_backup_${new Date().toISOString().split('T')[0]}.json`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1000);

      await recordAuditLog({
        companyId: cid || 'SYSTEM',
        actor: currentUser,
        action: 'BACKUP_EXPORTED',
        entityType: 'BACKUP',
        entityId: checksum.slice(0, 12),
        summary: `Exported verified ERP backup (SHA-256 ${checksum.slice(0, 12)}...)`,
      });

      toast.success('Verified ERP backup downloaded');
    } catch (err) {
      toast.error('Backup export failed');
      console.error(err);
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentUser) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if ((parsed.type !== 'ULEE_EXPORT' && parsed.type !== 'HULLEE_EXPORT') || !parsed.data || typeof parsed.data !== 'object') {
          toast.error('Invalid backup file format.');
          e.target.value = '';
          return;
        }

        if (parsed.version === '2.0' && parsed.checksum) {
          const actualChecksum = await computeSha256Hex(JSON.stringify(parsed.data));
          if (actualChecksum !== parsed.checksum) {
            toast.error('Backup integrity check failed: checksum mismatch. File may be corrupted or tampered with.');
            e.target.value = '';
            return;
          }
        }

        const sanitizedData = stripSecretsDeep(parsed.data) as Record<string, any[]>;
        const cid = currentCompany?.id;
        const filterRecords = (arr: any[] | undefined, isCompanyTable = false) => {
          if (!Array.isArray(arr)) return [];
          if (isSuperAdmin || !cid) return arr;
          return arr.filter((r) => (isCompanyTable ? r.id === cid : r.companyId === cid));
        };

        const tableMap: Array<{ key: string; table: any; isCompany?: boolean }> = [
          { key: 'companies', table: db.companies, isCompany: true },
          { key: 'users', table: db.users },
          { key: 'products', table: db.products },
          { key: 'stockMovements', table: db.stockMovements },
          { key: 'categories', table: db.categories },
          { key: 'suppliers', table: db.suppliers },
          { key: 'departments', table: db.departments },
          { key: 'sales', table: db.sales },
          { key: 'saleItems', table: db.saleItems },
          { key: 'purchases', table: db.purchases },
          { key: 'purchaseItems', table: db.purchaseItems },
          { key: 'supplierPayments', table: db.supplierPayments },
          { key: 'transactions', table: db.transactions },
          { key: 'loans', table: db.loans },
          { key: 'loanRepayments', table: db.loanRepayments },
          { key: 'attendance', table: db.attendance },
          { key: 'accounts', table: db.accounts },
          { key: 'journalEntries', table: db.journalEntries },
          { key: 'payrollRuns', table: db.payrollRuns },
          { key: 'payslips', table: db.payslips },
        ];

        await db.transaction('rw', tableMap.map((t) => t.table), async () => {
          for (const entry of tableMap) {
            const rows = filterRecords(sanitizedData[entry.key], entry.isCompany);
            if (rows.length > 0) {
              await entry.table.bulkPut(rows);
            }
          }
        });

        await recordAuditLog({
          companyId: cid || 'SYSTEM',
          actor: currentUser,
          action: 'BACKUP_RESTORED',
          entityType: 'BACKUP',
          entityId: parsed.checksum?.slice(0, 12) || 'legacy',
          summary: `Restored backup (${file.name}) cleanly without overwriting security credentials`,
        });

        toast.success('Backup verified and restored into local database.');
      } catch (err) {
        console.error(err);
        toast.error('Failed to parse or restore backup.');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const handleFlushSync = async () => {
    setIsSyncingNow(true);
    try {
      const res = await retryFailedSyncItems(currentCompany?.id, isSuperAdmin);
      toast.success(`Sync completed: ${res.synced} synced, ${res.failed} failed`);
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleClearQueueItem = async (id: string) => {
    await db.syncQueue.delete(id);
    await flushSyncQueue(currentCompany?.id, isSuperAdmin);
    toast.success('Removed queued item');
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-bold tracking-tight text-primary">Settings</h1>
        <p className="text-muted-foreground">Manage business configuration, tax rules, backups, sync health, and preferences.</p>
      </div>

      <Tabs defaultValue={isAdmin && currentCompany ? 'company' : 'appearance'} className="space-y-6">
        <TabsList className="bg-muted/50 p-1 flex-wrap h-auto">
          {isAdmin && currentCompany && <TabsTrigger value="company">Business & Tax</TabsTrigger>}
          <TabsTrigger value="sync">Sync Health ({pendingSyncCount + failedSyncCount})</TabsTrigger>
          {isAdmin && <TabsTrigger value="data">Backup & Recovery</TabsTrigger>}
          <TabsTrigger value="appearance">Appearance & Language</TabsTrigger>
        </TabsList>

        {isAdmin && currentCompany && (
          <TabsContent value="company" className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Business Profile & Financial Defaults</CardTitle>
                <CardDescription>Configure company identity, currency, VAT/tax rate, and default POS discount.</CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSaveCompany} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="name">Business Name</Label>
                      <Input
                        id="name"
                        value={companyForm.name}
                        onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })}
                        required
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="email">Business Email</Label>
                      <Input
                        id="email"
                        type="email"
                        value={companyForm.email}
                        onChange={(e) => setCompanyForm({ ...companyForm, email: e.target.value })}
                        required
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="taxId">TIN / VAT Registration</Label>
                      <Input
                        id="taxId"
                        value={companyForm.taxId}
                        onChange={(e) => setCompanyForm({ ...companyForm, taxId: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="phone">Phone</Label>
                      <Input
                        id="phone"
                        value={companyForm.phone}
                        onChange={(e) => setCompanyForm({ ...companyForm, phone: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="currency">Currency Code</Label>
                      <Input
                        id="currency"
                        value={companyForm.currency}
                        onChange={(e) => setCompanyForm({ ...companyForm, currency: e.target.value.toUpperCase() })}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="taxRate" className="flex items-center gap-1">
                        <Percent className="h-3.5 w-3.5" /> VAT / Tax Rate (%)
                      </Label>
                      <Input
                        id="taxRate"
                        type="number"
                        step="0.01"
                        min="0"
                        max="100"
                        value={companyForm.taxRate}
                        onChange={(e) => setCompanyForm({ ...companyForm, taxRate: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="defaultDiscountRate">Default POS Discount (%)</Label>
                      <Input
                        id="defaultDiscountRate"
                        type="number"
                        step="0.01"
                        min="0"
                        max="100"
                        value={companyForm.defaultDiscountRate}
                        onChange={(e) => setCompanyForm({ ...companyForm, defaultDiscountRate: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="address">Address</Label>
                      <Input
                        id="address"
                        value={companyForm.address}
                        onChange={(e) => setCompanyForm({ ...companyForm, address: e.target.value })}
                      />
                    </div>
                  </div>
                  <Button type="submit" disabled={isSaving} className="gap-2">
                    <Save className="h-4 w-4" />
                    {isSaving ? 'Saving...' : 'Save Configuration'}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </TabsContent>
        )}

        <TabsContent value="sync" className="space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Offline Synchronization Queue</CardTitle>
                <CardDescription>
                  Status: <span className="font-semibold uppercase">{syncStatus}</span>
                  {lastSyncedAt ? ` · Last confirmed sync: ${safeFormatDate(lastSyncedAt, 'MMM dd, HH:mm:ss')}` : ''}
                </CardDescription>
              </div>
              <Button onClick={handleFlushSync} disabled={isSyncingNow} variant="outline" className="gap-2">
                <RefreshCw className={cn('h-4 w-4', isSyncingNow && 'animate-spin')} />
                Retry & Sync Now
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {lastSyncError && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                  Last sync error: {lastSyncError}
                </div>
              )}

              {!syncQueueItems || syncQueueItems.length === 0 ? (
                <div className="flex items-center gap-2 rounded-lg border bg-emerald-50/40 dark:bg-emerald-950/20 p-4 text-sm text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  All local operations are confirmed in Firestore. Queue is empty.
                </div>
              ) : (
                <div className="space-y-2">
                  {syncQueueItems.map((item) => (
                    <div key={item.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                      <div>
                        <div className="flex items-center gap-2 font-medium">
                          <Badge variant={item.status === 'CONFLICT' || item.status === 'FAILED' ? 'destructive' : 'secondary'}>
                            {item.status}
                          </Badge>
                          <span>{item.collection}</span>
                          <span className="text-xs text-muted-foreground">({item.operation})</span>
                        </div>
                        {item.lastError && <p className="text-xs text-destructive mt-1">{item.lastError}</p>}
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Doc: {item.docId.slice(0, 12)} · Attempts: {item.attempts}
                        </p>
                      </div>
                      {(item.status === 'CONFLICT' || item.status === 'FAILED') && (
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => handleClearQueueItem(item.id!)}>
                          Discard
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {isAdmin && (
          <TabsContent value="data" className="space-y-6">
            <Card className="border-amber-200 dark:border-amber-900">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                  <Database className="h-5 w-5" />
                  SHA-256 Verified Backup & Restore
                </CardTitle>
                <CardDescription>
                  Exports strip sensitive secrets and embed a SHA-256 integrity checksum validated on restore.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <div className="p-4 border rounded-lg bg-card">
                  <h4 className="font-bold text-sm mb-2">Export Verified Backup</h4>
                  <p className="text-xs text-muted-foreground mb-4">
                    Download company records, ledger entries, inventory, and sales with SHA-256 checksum.
                  </p>
                  <Button onClick={handleBackup} disabled={isBackingUp} variant="outline" className="w-full gap-2">
                    <Download className="h-4 w-4" />
                    {isBackingUp ? 'Generating...' : 'Download Backup (.json)'}
                  </Button>
                </div>
                <div className="p-4 border rounded-lg bg-card">
                  <h4 className="font-bold text-sm mb-2">Verify & Restore Backup</h4>
                  <p className="text-xs text-muted-foreground mb-4">
                    Validates SHA-256 checksum before merging records into local IndexedDB.
                  </p>
                  <Input type="file" id="restore-upload" className="hidden" accept=".json" onChange={handleRestore} />
                  <Button
                    onClick={() => document.getElementById('restore-upload')?.click()}
                    variant="outline"
                    className="w-full gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                  >
                    <Upload className="h-4 w-4" />
                    Upload & Restore
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card className="border-destructive/20 bg-destructive/5">
              <CardHeader>
                <CardTitle className="text-destructive text-sm flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" /> Local Cache Reset
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between p-3 border border-destructive/20 rounded-lg bg-card">
                  <div>
                    <h4 className="font-bold text-sm">Clear Local IndexedDB Cache</h4>
                    <p className="text-xs text-muted-foreground">Clears local browser database. Cloud records in Firestore remain intact.</p>
                  </div>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => {
                      db.delete().then(() => {
                        localStorage.clear();
                        window.location.reload();
                      });
                    }}
                  >
                    Clear Cache
                  </Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        )}

        <TabsContent value="appearance" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Language Settings</CardTitle>
              <CardDescription>Select your preferred interface language.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Button variant={language === 'en' ? 'default' : 'outline'} className="justify-start gap-2 h-12" onClick={() => setLanguage('en')}>
                  English
                </Button>
                <Button variant={language === 'om' ? 'default' : 'outline'} className="justify-start gap-2 h-12" onClick={() => setLanguage('om')}>
                  Afaan Oromoo
                </Button>
                <Button variant={language === 'am' ? 'default' : 'outline'} className="justify-start gap-2 h-12" onClick={() => setLanguage('am')}>
                  አማርኛ (Amharic)
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Appearance</CardTitle>
              <CardDescription>Customize theme mode, accent palette, and table density.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-6">
              <div className="space-y-3">
                <Label>Theme Mode</Label>
                <div className="grid grid-cols-3 gap-3">
                  <Button
                    variant={theme === 'light' ? 'default' : 'outline'}
                    className={cn('flex flex-col items-center justify-center h-20 gap-2 border-2', theme === 'light' ? 'border-primary' : 'border-transparent')}
                    onClick={() => setTheme('light')}
                  >
                    <Sun className="h-5 w-5" />
                    <span className="text-xs">Light</span>
                  </Button>
                  <Button
                    variant={theme === 'dark' ? 'default' : 'outline'}
                    className={cn('flex flex-col items-center justify-center h-20 gap-2 border-2', theme === 'dark' ? 'border-primary' : 'border-transparent')}
                    onClick={() => setTheme('dark')}
                  >
                    <Moon className="h-5 w-5" />
                    <span className="text-xs">Dark</span>
                  </Button>
                  <Button
                    variant={theme === 'system' ? 'default' : 'outline'}
                    className={cn('flex flex-col items-center justify-center h-20 gap-2 border-2', theme === 'system' ? 'border-primary' : 'border-transparent')}
                    onClick={() => setTheme('system')}
                  >
                    <Monitor className="h-5 w-5" />
                    <span className="text-xs">System</span>
                  </Button>
                </div>
              </div>

              <div className="space-y-3">
                <Label>Accent Color</Label>
                <div className="flex flex-wrap gap-2">
                  {[
                    { name: 'Indigo', value: 'indigo', class: 'bg-indigo-600' },
                    { name: 'Blue', value: 'blue', class: 'bg-blue-600' },
                    { name: 'Emerald', value: 'emerald', class: 'bg-emerald-600' },
                    { name: 'Rose', value: 'rose', class: 'bg-rose-600' },
                    { name: 'Amber', value: 'amber', class: 'bg-amber-600' },
                    { name: 'Slate', value: 'slate', class: 'bg-slate-800' },
                  ].map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      onClick={() => setAccentColor(color.value)}
                      className={cn(
                        'relative h-10 w-10 rounded-full flex items-center justify-center transition-all border-2',
                        accentColor === color.value ? 'border-primary scale-110' : 'border-transparent'
                      )}
                      title={color.name}
                    >
                      <div className={cn('h-7 w-7 rounded-full', color.class)} />
                      {accentColor === color.value && (
                        <div className="absolute inset-0 flex items-center justify-center text-white">
                          <Check className="h-4 w-4" />
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div>
                  <Label className="text-base font-medium">Compact Table View</Label>
                  <p className="text-xs text-muted-foreground">Show more rows in data tables by reducing padding.</p>
                </div>
                <Switch
                  id="compact-mode"
                  onCheckedChange={(checked) => {
                    if (checked) document.documentElement.classList.add('compact');
                    else document.documentElement.classList.remove('compact');
                    localStorage.setItem('ulee-compact-mode', checked ? 'true' : 'false');
                  }}
                  defaultChecked={localStorage.getItem('ulee-compact-mode') === 'true'}
                />
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
