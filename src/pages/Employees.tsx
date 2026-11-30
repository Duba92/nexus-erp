import React, { useMemo, useState } from 'react';
import { db, type Attendance, type User } from '@/src/lib/db';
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
import { Plus, Search, Pencil, Trash2, Calendar, Clock, LogIn, LogOut, Ban, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/src/components/ui/badge';
import { Avatar, AvatarFallback } from '@/src/components/ui/avatar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import { useTranslation } from '@/src/lib/i18n';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';
import { safeFormatDate } from '@/src/lib/pdf';
import { format } from 'date-fns';

const AVAILABLE_PERMISSIONS = ['inventory', 'pos', 'hr', 'sales', 'loans', 'purchases', 'accounting', 'payroll'];

export default function Employees() {
  const { currentUser, currentCompany } = useAuthStore();
  const { t, formatCurrency } = useTranslation();

  const employees = useLiveQuery(async () => {
    if (!currentUser) return [];
    if (currentUser.role === 'SUPER_ADMIN' && !currentCompany) {
      return db.users.toArray();
    }
    return currentCompany ? db.users.where('companyId').equals(currentCompany.id!).toArray() : [];
  }, [currentCompany?.id, currentUser?.role]);

  const departments = useLiveQuery(async () => {
    if (!currentUser) return [];
    if (currentUser.role === 'SUPER_ADMIN' && !currentCompany) {
      return db.departments.toArray();
    }
    return currentCompany ? db.departments.where('companyId').equals(currentCompany.id!).toArray() : [];
  }, [currentCompany?.id, currentUser?.role]);

  const attendanceLogs = useLiveQuery(async () => {
    if (!currentCompany) return [];
    const list = await db.attendance.where('companyId').equals(currentCompany.id!).toArray();
    return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [currentCompany?.id]);

  const allCompanies = useLiveQuery(() => db.companies.toArray());

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<User | null>(null);
  const [isDeptOpen, setIsDeptOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>(['pos']);
  const [attendanceDate, setAttendanceDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));

  const filteredEmployees = useMemo(
    () =>
      (employees || []).filter(
        (e) =>
          e.fullName.toLowerCase().includes(search.toLowerCase()) ||
          (e.email || '').toLowerCase().includes(search.toLowerCase()) ||
          (e.phone || '').includes(search)
      ),
    [employees, search]
  );

  const dayAttendance = useMemo(
    () =>
      (attendanceLogs || []).filter(
        (a) => safeFormatDate(a.date, 'yyyy-MM-dd') === attendanceDate
      ),
    [attendanceLogs, attendanceDate]
  );

  const handleAddDept = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!currentCompany || !currentUser) return;
    const formData = new FormData(e.currentTarget);
    const deptId = crypto.randomUUID();
    const deptData = {
      id: deptId,
      companyId: currentCompany.id!,
      name: (formData.get('name') as string).trim(),
      description: (formData.get('description') as string)?.trim() || undefined,
      createdAt: new Date(),
    };
    await db.departments.add(deptData);
    const syncStatus = await syncWrite({
      companyId: currentCompany.id!,
      collection: 'departments',
      docId: deptId,
      operation: 'CREATE',
      payload: deptData,
    });
    toast.success(syncStatus === 'synced' ? 'Department created.' : 'Saved offline — queued for sync.');
    setIsDeptOpen(false);
  };

  const handleAddEmployee = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!currentUser) return;

    const formElement = e.currentTarget;
    const formData = new FormData(formElement);
    const targetCompanyId =
      currentUser.role === 'SUPER_ADMIN' && !currentCompany
        ? (formData.get('companyId') as string)
        : currentCompany?.id;

    if (!targetCompanyId) {
      toast.error('Company assignment is required');
      return;
    }

    if (!navigator.onLine) {
      toast.error('Internet connection is required to provision a new employee in Firebase Authentication.');
      return;
    }

    const phone = formData.get('phone') as string;
    const normalizedPhone = normalizePhone(phone);
    const password = formData.get('password') as string;

    if (normalizedPhone.length < 9) {
      toast.error('Enter a valid employee phone number.');
      return;
    }
    if (!password || password.length < 8) {
      toast.error('Temporary password must be at least 8 characters.');
      return;
    }

    try {
      const firebaseUid = await createSecondaryAuthUser(normalizedPhone, password);
      const role = (formData.get('role') as User['role']) || 'EMPLOYEE';
      const salaryVal = parseFloat(formData.get('salary') as string);
      const cleanedSalary = Number.isFinite(salaryVal) && salaryVal >= 0 ? salaryVal : 0;
      const cleanedDeptId = (formData.get('departmentId') as string) || undefined;
      const now = new Date();

      const employeeData: User = {
        id: firebaseUid,
        firebaseUid,
        companyId: targetCompanyId,
        fullName: (formData.get('fullName') as string).trim(),
        email: formatPhoneToEmail(normalizedPhone),
        recoveryEmail: (formData.get('recoveryEmail') as string)?.trim() || undefined,
        role,
        permissions: selectedPermissions,
        phone: normalizedPhone,
        salary: cleanedSalary,
        departmentId: cleanedDeptId === 'none' ? undefined : cleanedDeptId,
        status: 'ACTIVE',
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      await db.users.add(employeeData);
      await syncWrite({
        companyId: targetCompanyId,
        collection: 'users',
        docId: firebaseUid,
        operation: 'CREATE',
        payload: employeeData,
      });

      await recordAuditLog({
        companyId: targetCompanyId,
        actor: currentUser,
        action: 'EMPLOYEE_ONBOARDED',
        entityType: 'USER',
        entityId: firebaseUid,
        summary: `Onboarded ${employeeData.fullName} (${role})`,
      });

      toast.success(`Employee "${employeeData.fullName}" onboarded with Firebase Authentication.`);
      formElement.reset();
      setSelectedPermissions(['pos']);
      setIsAddOpen(false);
    } catch (err: any) {
      toast.error('Onboarding failed: ' + getFriendlyAuthError(err, 'provision'));
    }
  };

  const handleUpdateEmployee = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingEmployee || !currentUser) return;
    const formData = new FormData(e.currentTarget);

    const role = (formData.get('role') as User['role']) || editingEmployee.role;
    const normalizedPhone = normalizePhone((formData.get('phone') as string) || editingEmployee.phone);
    const salaryVal = parseFloat(formData.get('salary') as string);

    const updatedData: Partial<User> = {
      fullName: (formData.get('fullName') as string).trim(),
      recoveryEmail: (formData.get('recoveryEmail') as string)?.trim() || undefined,
      role,
      permissions: selectedPermissions,
      phone: normalizedPhone,
      salary: Number.isFinite(salaryVal) && salaryVal >= 0 ? salaryVal : 0,
      departmentId: (formData.get('departmentId') as string) === 'none' ? undefined : (formData.get('departmentId') as string),
      updatedAt: new Date(),
      version: (editingEmployee.version || 1) + 1,
    };

    await db.users.update(editingEmployee.id!, updatedData);
    const syncStatus = await syncWrite({
      companyId: editingEmployee.companyId || 'SYSTEM',
      collection: 'users',
      docId: editingEmployee.id!,
      operation: 'UPDATE',
      payload: { ...editingEmployee, ...updatedData },
    });

    await recordAuditLog({
      companyId: editingEmployee.companyId || 'SYSTEM',
      actor: currentUser,
      action: 'EMPLOYEE_UPDATED',
      entityType: 'USER',
      entityId: editingEmployee.id!,
      summary: `Updated employee "${updatedData.fullName}" (${role})`,
    });

    toast.success(syncStatus === 'synced' ? 'Employee updated.' : 'Saved offline — queued for sync.');
    setIsEditOpen(false);
    setEditingEmployee(null);
  };

  const toggleEmployeeStatus = async (emp: User) => {
    if (!currentUser || emp.id === currentUser.id) return;
    const nextStatus: User['status'] = emp.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
    await db.users.update(emp.id!, { status: nextStatus, updatedAt: new Date() });
    await syncWrite({
      companyId: emp.companyId || 'SYSTEM',
      collection: 'users',
      docId: emp.id!,
      operation: 'UPDATE',
      payload: { ...emp, status: nextStatus },
    });
    toast.success(`${emp.fullName} is now ${nextStatus}`);
  };

  const handleDelete = async (emp: User) => {
    if (!currentUser || emp.id === currentUser.id) {
      toast.error('Cannot remove your own active account.');
      return;
    }
    if (!confirm(`Remove employee "${emp.fullName}"?`)) return;
    await db.users.delete(emp.id!);
    const syncStatus = await syncWrite({
      companyId: emp.companyId || 'SYSTEM',
      collection: 'users',
      docId: emp.id!,
      operation: 'DELETE',
    });
    toast.success(syncStatus === 'synced' ? 'Employee removed.' : 'Deletion queued for sync.');
  };

  const recordAttendance = async (emp: User, status: Attendance['status']) => {
    if (!currentCompany) return;
    const existing = dayAttendance.find((a) => a.employeeId === emp.id);
    const now = new Date();
    if (existing) {
      const updated = { ...existing, status, updatedAt: now };
      await db.attendance.update(existing.id!, { status, updatedAt: now });
      await syncWrite({ companyId: currentCompany.id!, collection: 'attendance', docId: existing.id!, operation: 'UPDATE', payload: updated });
      toast.success(`Updated attendance for ${emp.fullName}`);
      return;
    }

    const attId = crypto.randomUUID();
    const record: Attendance = {
      id: attId,
      companyId: currentCompany.id!,
      employeeId: emp.id!,
      date: new Date(`${attendanceDate}T09:00:00`),
      checkIn: now,
      status,
      createdAt: now,
      updatedAt: now,
    };
    await db.attendance.add(record);
    await syncWrite({ companyId: currentCompany.id!, collection: 'attendance', docId: attId, operation: 'CREATE', payload: record });
    toast.success(`Checked in ${emp.fullName} (${status})`);
  };

  const recordCheckOut = async (att: Attendance) => {
    const now = new Date();
    await db.attendance.update(att.id!, { checkOut: now, updatedAt: now });
    await syncWrite({
      companyId: att.companyId,
      collection: 'attendance',
      docId: att.id!,
      operation: 'UPDATE',
      payload: { ...att, checkOut: now, updatedAt: now },
    });
    toast.success('Check-out recorded.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{t('employees')}</h1>
          <p className="text-muted-foreground">Staff onboarding, roles, departments, and daily attendance.</p>
        </div>
        <div className="flex gap-2">
          <Dialog open={isDeptOpen} onOpenChange={setIsDeptOpen}>
            <DialogTrigger render={<Button variant="outline" disabled={!currentCompany} />}>
              <Plus className="mr-2 h-4 w-4" />
              Department
            </DialogTrigger>
            <DialogContent className="sm:max-w-[400px]">
              <form onSubmit={handleAddDept}>
                <DialogHeader>
                  <DialogTitle>Add Department</DialogTitle>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid gap-2">
                    <Label htmlFor="name">Department Name</Label>
                    <Input id="name" name="name" required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="description">Description</Label>
                    <Input id="description" name="description" />
                  </div>
                </div>
                <DialogFooter>
                  <Button type="submit">Create Department</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
            <DialogTrigger render={<Button />}>
              <Plus className="mr-2 h-4 w-4" />
              {t('register_employee')}
            </DialogTrigger>
            <DialogContent className="sm:max-w-[540px] max-h-[92vh] overflow-y-auto">
              <form onSubmit={handleAddEmployee}>
                <DialogHeader>
                  <DialogTitle>{t('register_employee')}</DialogTitle>
                  <DialogDescription>
                    Creates a Firebase Authentication account and assigns company permissions.
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4 sm:grid-cols-2">
                  {currentUser?.role === 'SUPER_ADMIN' && !currentCompany && (
                    <div className="grid gap-2 sm:col-span-2">
                      <Label htmlFor="companyId">Company</Label>
                      <Select name="companyId">
                        <SelectTrigger>
                          <SelectValue placeholder="Select company" />
                        </SelectTrigger>
                        <SelectContent>
                          {allCompanies?.map((c) => (
                            <SelectItem key={c.id} value={c.id!}>
                              {c.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="grid gap-2 sm:col-span-2">
                    <Label htmlFor="fullName">Full Name</Label>
                    <Input id="fullName" name="fullName" required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="phone">Login Phone</Label>
                    <Input id="phone" name="phone" placeholder="+2519..." required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="recoveryEmail">Recovery Email (Optional)</Label>
                    <Input id="recoveryEmail" name="recoveryEmail" type="email" />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="role">Role</Label>
                    <Select name="role" defaultValue="CASHIER">
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="MANAGER">Manager</SelectItem>
                        <SelectItem value="CASHIER">Cashier</SelectItem>
                        <SelectItem value="EMPLOYEE">Employee</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="departmentId">Department</Label>
                    <Select name="departmentId" defaultValue="none">
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">General</SelectItem>
                        {departments?.map((d) => (
                          <SelectItem key={d.id} value={d.id!}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="salary">Monthly Base Salary (ETB)</Label>
                    <Input id="salary" name="salary" type="number" min={0} step="0.01" defaultValue="0" />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="password">Temporary Password (min 8)</Label>
                    <Input id="password" name="password" type="password" minLength={8} required />
                  </div>
                  <div className="grid gap-2 sm:col-span-2">
                    <Label>Module Permissions</Label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 border rounded-md">
                      {AVAILABLE_PERMISSIONS.map((perm) => (
                        <label key={perm} className="flex items-center space-x-2 text-xs capitalize cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedPermissions.includes(perm)}
                            onChange={(e) => {
                              setSelectedPermissions((prev) =>
                                e.target.checked ? [...prev, perm] : prev.filter((p) => p !== perm)
                              );
                            }}
                            className="h-4 w-4 rounded"
                          />
                          <span>{perm}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button type="submit">{t('register_employee')}</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <Tabs defaultValue="list" className="space-y-4">
        <TabsList>
          <TabsTrigger value="list">Staff Directory</TabsTrigger>
          <TabsTrigger value="attendance">Daily Attendance</TabsTrigger>
        </TabsList>

        <TabsContent value="list">
          <Card>
            <CardHeader className="pb-3">
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search by name, phone, or email..."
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
                    <TableHead>Employee</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Department</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Base Salary</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEmployees.length > 0 ? (
                    filteredEmployees.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <Avatar className="h-8 w-8">
                              <AvatarFallback>{e.fullName.charAt(0)}</AvatarFallback>
                            </Avatar>
                            <div className="flex flex-col">
                              <span className="font-medium">{e.fullName}</span>
                              <span className="text-xs text-muted-foreground">{e.phone}</span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="text-[10px]">
                            {e.role.replace('_', ' ')}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {departments?.find((d) => d.id === e.departmentId)?.name || 'General'}
                        </TableCell>
                        <TableCell>
                          <Badge variant={e.status === 'SUSPENDED' ? 'destructive' : 'outline'} className="text-[10px]">
                            {e.status || 'ACTIVE'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatCurrency(e.salary || 0)}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => {
                              setEditingEmployee(e);
                              setSelectedPermissions(e.permissions || []);
                              setIsEditOpen(true);
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          {e.id !== currentUser?.id && (
                            <>
                              <Button
                                variant="ghost"
                                size="icon"
                                title={e.status === 'SUSPENDED' ? 'Activate' : 'Suspend'}
                                onClick={() => toggleEmployeeStatus(e)}
                              >
                                {e.status === 'SUSPENDED' ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                                ) : (
                                  <Ban className="h-4 w-4 text-amber-600" />
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-destructive hover:text-destructive"
                                onClick={() => handleDelete(e)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                        No employees found.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="attendance">
          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Calendar className="h-5 w-5" />
                  Attendance Register
                </CardTitle>
                <CardDescription>Daily check-in, check-out, and status tracking.</CardDescription>
              </div>
              <Input
                type="date"
                className="w-full sm:w-44"
                value={attendanceDate}
                onChange={(e) => setAttendanceDate(e.target.value)}
              />
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Check-In</TableHead>
                    <TableHead>Check-Out</TableHead>
                    <TableHead className="text-right">Mark Attendance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEmployees.map((emp) => {
                    const att = dayAttendance.find((a) => a.employeeId === emp.id);
                    return (
                      <TableRow key={emp.id}>
                        <TableCell className="font-medium">{emp.fullName}</TableCell>
                        <TableCell>
                          {att ? (
                            <Badge variant={att.status === 'ABSENT' ? 'destructive' : 'secondary'}>
                              {att.status}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">Not marked</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {att?.checkIn ? safeFormatDate(att.checkIn, 'HH:mm') : '-'}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {att?.checkOut ? safeFormatDate(att.checkOut, 'HH:mm') : '-'}
                        </TableCell>
                        <TableCell className="text-right space-x-1">
                          <Button size="sm" variant="outline" onClick={() => recordAttendance(emp, 'PRESENT')}>
                            <LogIn className="mr-1 h-3.5 w-3.5" />
                            Present
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => recordAttendance(emp, 'LATE')}>
                            <Clock className="mr-1 h-3.5 w-3.5" />
                            Late
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => recordAttendance(emp, 'ABSENT')}>
                            Absent
                          </Button>
                          {att && !att.checkOut && att.status !== 'ABSENT' && (
                            <Button size="sm" variant="secondary" onClick={() => recordCheckOut(att)}>
                              <LogOut className="mr-1 h-3.5 w-3.5" />
                              Out
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="sm:max-w-[540px]">
          {editingEmployee && (
            <form onSubmit={handleUpdateEmployee}>
              <DialogHeader>
                <DialogTitle>Edit Employee</DialogTitle>
                <DialogDescription>Update role, salary, and module permissions.</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4 sm:grid-cols-2">
                <div className="grid gap-2 sm:col-span-2">
                  <Label htmlFor="edit-fullName">Full Name</Label>
                  <Input id="edit-fullName" name="fullName" defaultValue={editingEmployee.fullName} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-phone">Phone</Label>
                  <Input id="edit-phone" name="phone" defaultValue={editingEmployee.phone} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-recoveryEmail">Recovery Email</Label>
                  <Input id="edit-recoveryEmail" name="recoveryEmail" type="email" defaultValue={editingEmployee.recoveryEmail} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-role">Role</Label>
                  <Select name="role" defaultValue={editingEmployee.role}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="MANAGER">Manager</SelectItem>
                      <SelectItem value="CASHIER">Cashier</SelectItem>
                      <SelectItem value="EMPLOYEE">Employee</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-departmentId">Department</Label>
                  <Select name="departmentId" defaultValue={editingEmployee.departmentId || 'none'}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">General</SelectItem>
                      {departments?.map((d) => (
                        <SelectItem key={d.id} value={d.id!}>
                          {d.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2 sm:col-span-2">
                  <Label htmlFor="edit-salary">Base Salary (ETB)</Label>
                  <Input id="edit-salary" name="salary" type="number" step="0.01" defaultValue={editingEmployee.salary || 0} />
                </div>
                <div className="grid gap-2 sm:col-span-2">
                  <Label>Module Permissions</Label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 border rounded-md">
                    {AVAILABLE_PERMISSIONS.map((perm) => (
                      <label key={perm} className="flex items-center space-x-2 text-xs capitalize cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedPermissions.includes(perm)}
                          onChange={(e) => {
                            setSelectedPermissions((prev) =>
                              e.target.checked ? [...prev, perm] : prev.filter((p) => p !== perm)
                            );
                          }}
                          className="h-4 w-4 rounded"
                        />
                        <span>{perm}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <DialogFooter>
                <Button type="submit">Save Changes</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
