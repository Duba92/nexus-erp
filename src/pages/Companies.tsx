import React, { useState } from 'react';
import { db, type Company, type User } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import {
  normalizePhone,
  formatPhoneToEmail,
  createSecondaryAuthUser,
  getFriendlyAuthError,
} from '@/src/lib/firebase';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Card,
  CardContent,
  CardHeader,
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
import { Badge } from '@/src/components/ui/badge';
import { Plus, Search, Building2, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from '@/src/lib/i18n';
import { Separator } from '@/src/components/ui/separator';
import { syncWrite } from '@/src/lib/syncQueue';
import { ensureDefaultAccounts } from '@/src/lib/accounting';
import { recordAuditLog } from '@/src/lib/audit';

const ALL_MODULES = ['pos', 'inventory', 'hr', 'loans', 'expenses', 'purchases', 'accounting', 'payroll'];

export default function Companies() {
  const { t } = useTranslation();
  const { currentUser } = useAuthStore();
  const companies = useLiveQuery(() => db.companies.toArray());
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState<Company | null>(null);
  const [search, setSearch] = useState('');

  if (currentUser?.role !== 'SUPER_ADMIN') {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center gap-4">
        <Building2 className="h-12 w-12 text-muted-foreground/20" />
        <p className="text-muted-foreground font-medium">Access Denied. Restricted to Super Admins.</p>
      </div>
    );
  }

  const filteredCompanies = (companies || []).filter(
    (c) =>
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      (c.email || '').toLowerCase().includes(search.toLowerCase())
  );

  const handleCreateCompany = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!navigator.onLine) {
      toast.error('Internet connection is required to provision a company administrator in Firebase Authentication.');
      return;
    }

    const formElement = e.currentTarget;
    const formData = new FormData(formElement);
    const selectedModules = (formData.getAll('modules') as string[]) || [];
    const adminPhone = formData.get('adminPhone') as string;
    const normalizedAdminPhone = normalizePhone(adminPhone);
    const adminPassword = formData.get('adminPassword') as string;

    if (normalizedAdminPhone.length < 9) {
      toast.error('Please enter a valid owner phone number.');
      return;
    }
    if (!adminPassword || adminPassword.length < 8) {
      toast.error('Owner initial password must be at least 8 characters.');
      return;
    }

    try {
      const firebaseUid = await createSecondaryAuthUser(normalizedAdminPhone, adminPassword);
      const companyId = crypto.randomUUID();
      const now = new Date();

      const companyObj: Company = {
        id: companyId,
        name: (formData.get('name') as string).trim(),
        email: (formData.get('email') as string).trim(),
        phone: (formData.get('phone') as string)?.trim() || undefined,
        address: (formData.get('address') as string)?.trim() || undefined,
        taxId: (formData.get('taxId') as string)?.trim() || undefined,
        taxRate: parseFloat(formData.get('taxRate') as string) || 0,
        currency: 'ETB',
        defaultDiscountRate: 0,
        allowedModules: selectedModules,
        ownerUid: firebaseUid,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      const adminObj: User = {
        id: firebaseUid,
        firebaseUid,
        companyId,
        fullName: `${companyObj.name} Admin`,
        phone: normalizedAdminPhone,
        email: formatPhoneToEmail(normalizedAdminPhone),
        recoveryEmail: companyObj.email || undefined,
        role: 'COMPANY_ADMIN',
        permissions: selectedModules,
        status: 'ACTIVE',
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      await db.companies.add(companyObj);
      await db.users.add(adminObj);

      await syncWrite({
        companyId,
        collection: 'companies',
        docId: companyId,
        operation: 'CREATE',
        payload: companyObj,
      });
      await syncWrite({
        companyId,
        collection: 'users',
        docId: firebaseUid,
        operation: 'CREATE',
        payload: adminObj,
      });
      await ensureDefaultAccounts(companyId);

      await recordAuditLog({
        companyId,
        actor: currentUser,
        action: 'COMPANY_PROVISIONED',
        entityType: 'COMPANY',
        entityId: companyId,
        summary: `Provisioned company "${companyObj.name}" and owner ${normalizedAdminPhone}`,
      });

      toast.success(`Company "${companyObj.name}" provisioned. Owner ${normalizedAdminPhone} can sign in immediately.`);
      formElement.reset();
      setIsCreateOpen(false);
    } catch (err: any) {
      toast.error('Provisioning failed: ' + getFriendlyAuthError(err, 'provision'));
    }
  };

  const handleUpdateCompany = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingCompany) return;
    const formData = new FormData(e.currentTarget);
    const selectedModules = (formData.getAll('modules') as string[]) || [];

    const updates: Partial<Company> = {
      name: (formData.get('name') as string).trim(),
      email: (formData.get('email') as string).trim(),
      phone: (formData.get('phone') as string)?.trim() || undefined,
      address: (formData.get('address') as string)?.trim() || undefined,
      taxId: (formData.get('taxId') as string)?.trim() || undefined,
      taxRate: parseFloat(formData.get('taxRate') as string) || 0,
      status: (formData.get('status') as Company['status']) || 'ACTIVE',
      allowedModules: selectedModules,
      updatedAt: new Date(),
      version: (editingCompany.version || 1) + 1,
    };

    try {
      await db.companies.update(editingCompany.id!, updates);
      const syncStatus = await syncWrite({
        companyId: editingCompany.id!,
        collection: 'companies',
        docId: editingCompany.id!,
        operation: 'UPDATE',
        payload: { ...editingCompany, ...updates },
      });
      await recordAuditLog({
        companyId: editingCompany.id!,
        actor: currentUser,
        action: 'COMPANY_UPDATED',
        entityType: 'COMPANY',
        entityId: editingCompany.id!,
        summary: `Updated company "${updates.name}" (${updates.status})`,
      });
      toast.success(syncStatus === 'synced' ? 'Company updated.' : 'Update queued for sync.');
      setIsEditOpen(false);
      setEditingCompany(null);
    } catch {
      toast.error('Failed to update company');
    }
  };

  const handleDelete = async (company: Company) => {
    const prodCount = await db.products.where('companyId').equals(company.id!).count();
    const saleCount = await db.sales.where('companyId').equals(company.id!).count();
    if ((prodCount > 0 || saleCount > 0) && company.status !== 'SUSPENDED') {
      toast.error('Suspend the company first before deleting an active workspace with products or sales.');
      return;
    }

    if (!confirm(`Permanently delete "${company.name}"? This cannot be undone.`)) return;
    await db.companies.delete(company.id!);
    const syncStatus = await syncWrite({
      companyId: company.id!,
      collection: 'companies',
      docId: company.id!,
      operation: 'DELETE',
    });
    await recordAuditLog({
      companyId: 'SYSTEM',
      actor: currentUser,
      action: 'COMPANY_DELETED',
      entityType: 'COMPANY',
      entityId: company.id!,
      summary: `Deleted company "${company.name}"`,
    });
    toast.success(syncStatus === 'synced' ? 'Company deleted.' : 'Deletion queued for sync.');
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{t('companies')}</h1>
          <p className="text-muted-foreground">Provision, configure, suspend, or audit business tenants.</p>
        </div>
        <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
          <DialogTrigger render={<Button />}>
            <Plus className="mr-2 h-4 w-4" />
            {t('add_company')}
          </DialogTrigger>
          <DialogContent className="sm:max-w-[520px] max-h-[92vh] overflow-y-auto">
            <form onSubmit={handleCreateCompany} className="space-y-5">
              <DialogHeader>
                <DialogTitle>{t('add_company')}</DialogTitle>
                <DialogDescription>
                  Creates a company workspace and registers its owner in Firebase Authentication.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3.5">
                <div className="grid gap-1.5">
                  <Label htmlFor="name">Company Name</Label>
                  <Input id="name" name="name" required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="email">Business Email</Label>
                    <Input id="email" name="email" type="email" required />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="phone">Business Phone</Label>
                    <Input id="phone" name="phone" placeholder="+251 ..." />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="taxId">Tax ID / TIN</Label>
                    <Input id="taxId" name="taxId" />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="taxRate">VAT / Tax Rate (%)</Label>
                    <Input id="taxRate" name="taxRate" type="number" step="0.01" min={0} max={100} defaultValue="0" />
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="address">Address</Label>
                  <Input id="address" name="address" placeholder="Addis Ababa, Ethiopia" />
                </div>
                <Separator />
                <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Subscribed Modules
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_MODULES.map((mod) => (
                    <label key={mod} className="flex items-center gap-2 text-sm capitalize cursor-pointer">
                      <input type="checkbox" name="modules" value={mod} defaultChecked className="h-4 w-4 rounded" />
                      {mod}
                    </label>
                  ))}
                </div>
                <Separator />
                <div className="grid gap-1.5">
                  <Label htmlFor="adminPhone">Owner Login Phone</Label>
                  <Input id="adminPhone" name="adminPhone" placeholder="+2519..." required />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="adminPassword">Owner Temporary Password (min 8 chars)</Label>
                  <Input id="adminPassword" name="adminPassword" type="password" minLength={8} required />
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" className="w-full font-semibold">
                  Provision Company & Owner
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardHeader>
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search companies..."
              className="pl-10"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Company</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredCompanies.length > 0 ? (
                filteredCompanies.map((company) => (
                  <TableRow key={company.id}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-3">
                        <div className="flex h-8 w-8 items-center justify-center rounded bg-primary/10 text-primary">
                          <Building2 className="h-4 w-4" />
                        </div>
                        <div>
                          <p>{company.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {company.allowedModules?.length || 0} modules · Tax {company.taxRate || 0}%
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">{company.email || '-'}</TableCell>
                    <TableCell className="text-xs">{company.phone || '-'}</TableCell>
                    <TableCell>
                      <Badge variant={company.status === 'SUSPENDED' ? 'destructive' : 'secondary'}>
                        {company.status || 'ACTIVE'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          setEditingCompany(company);
                          setIsEditOpen(true);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive"
                        onClick={() => handleDelete(company)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                    No companies found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="sm:max-w-[520px] max-h-[92vh] overflow-y-auto">
          {editingCompany && (
            <form onSubmit={handleUpdateCompany} className="space-y-5">
              <DialogHeader>
                <DialogTitle>Edit Company</DialogTitle>
                <DialogDescription>Update profile, tax settings, status, and module subscriptions.</DialogDescription>
              </DialogHeader>
              <div className="grid gap-3.5">
                <div className="grid gap-1.5">
                  <Label htmlFor="edit-name">Name</Label>
                  <Input id="edit-name" name="name" defaultValue={editingCompany.name} required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="edit-email">Email</Label>
                    <Input id="edit-email" name="email" type="email" defaultValue={editingCompany.email} required />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="edit-phone">Phone</Label>
                    <Input id="edit-phone" name="phone" defaultValue={editingCompany.phone} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="edit-taxId">Tax ID</Label>
                    <Input id="edit-taxId" name="taxId" defaultValue={editingCompany.taxId} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="edit-taxRate">Tax Rate (%)</Label>
                    <Input id="edit-taxRate" name="taxRate" type="number" step="0.01" defaultValue={editingCompany.taxRate || 0} />
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="edit-address">Address</Label>
                  <Input id="edit-address" name="address" defaultValue={editingCompany.address} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="edit-status">Status</Label>
                  <select
                    id="edit-status"
                    name="status"
                    defaultValue={editingCompany.status || 'ACTIVE'}
                    className="flex h-9 w-full rounded-md border bg-background px-3 py-1 text-sm"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="SUSPENDED">SUSPENDED</option>
                  </select>
                </div>
                <Separator />
                <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Subscribed Modules
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_MODULES.map((mod) => (
                    <label key={mod} className="flex items-center gap-2 text-sm capitalize cursor-pointer">
                      <input
                        type="checkbox"
                        name="modules"
                        value={mod}
                        defaultChecked={editingCompany.allowedModules?.includes(mod)}
                        className="h-4 w-4 rounded"
                      />
                      {mod}
                    </label>
                  ))}
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" className="w-full font-semibold">
                  Save & Sync Company
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
