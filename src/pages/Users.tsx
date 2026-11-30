import React, { useState } from 'react';
import { db, type User as DbUser } from '@/src/lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuthStore } from '@/src/store/useAuthStore';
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
import { Input } from '@/src/components/ui/input';
import { Search, User, Trash2, ShieldCheck, Building2, Ban, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/src/components/ui/badge';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';

export default function Users() {
  const { currentUser } = useAuthStore();
  const users = useLiveQuery(() => db.users.toArray());
  const companies = useLiveQuery(() => db.companies.toArray());
  const [search, setSearch] = useState('');

  if (currentUser?.role !== 'SUPER_ADMIN') {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center gap-4">
        <ShieldCheck className="h-12 w-12 text-muted-foreground/20" />
        <p className="text-muted-foreground font-medium">Access Denied.</p>
      </div>
    );
  }

  const filteredUsers = (users || []).filter(
    (u) =>
      u.fullName.toLowerCase().includes(search.toLowerCase()) ||
      u.phone.toLowerCase().includes(search.toLowerCase()) ||
      (u.email || '').toLowerCase().includes(search.toLowerCase())
  );

  const getCompanyName = (companyId?: string) => {
    if (!companyId) return 'System';
    return companies?.find((c) => c.id === companyId)?.name || 'Unknown';
  };

  const toggleStatus = async (user: DbUser) => {
    if (user.id === currentUser.id) {
      toast.error('Cannot suspend your own active Super Admin account.');
      return;
    }
    const nextStatus: DbUser['status'] = user.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
    await db.users.update(user.id!, { status: nextStatus, updatedAt: new Date() });
    await syncWrite({
      companyId: user.companyId || 'SYSTEM',
      collection: 'users',
      docId: user.id!,
      operation: 'UPDATE',
      payload: { ...user, status: nextStatus },
    });
    await recordAuditLog({
      companyId: user.companyId || 'SYSTEM',
      actor: currentUser,
      action: nextStatus === 'SUSPENDED' ? 'USER_SUSPENDED' : 'USER_ACTIVATED',
      entityType: 'USER',
      entityId: user.id!,
      summary: `Set ${user.fullName} status to ${nextStatus}`,
    });
    toast.success(`User status updated to ${nextStatus}`);
  };

  const handleDelete = async (user: DbUser) => {
    if (user.id === currentUser.id) {
      toast.error('Cannot delete your own account');
      return;
    }
    if (!confirm(`Delete user "${user.fullName}"?`)) return;
    await db.users.delete(user.id!);
    const syncStatus = await syncWrite({
      companyId: user.companyId || 'SYSTEM',
      collection: 'users',
      docId: user.id!,
      operation: 'DELETE',
    });
    await recordAuditLog({
      companyId: user.companyId || 'SYSTEM',
      actor: currentUser,
      action: 'USER_DELETED',
      entityType: 'USER',
      entityId: user.id!,
      summary: `Deleted user "${user.fullName}"`,
    });
    toast.success(syncStatus === 'synced' ? 'User deleted.' : 'Deletion queued for sync.');
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">System Users</h1>
          <p className="text-muted-foreground">Audit and manage all accounts across companies.</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search users by name, phone, or email..."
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
                <TableHead>User</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Phone / Email</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredUsers.length > 0 ? (
                filteredUsers.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-3">
                        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary">
                          <User className="h-4 w-4" />
                        </div>
                        {user.fullName}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2 text-xs">
                        <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>{getCompanyName(user.companyId)}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={user.role === 'SUPER_ADMIN' ? 'default' : 'secondary'}>
                        {user.role}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant={user.status === 'SUSPENDED' ? 'destructive' : 'outline'}>
                        {user.status || 'ACTIVE'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div>{user.phone}</div>
                      <div className="text-muted-foreground">{user.email}</div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        title={user.status === 'SUSPENDED' ? 'Activate User' : 'Suspend User'}
                        onClick={() => toggleStatus(user)}
                      >
                        {user.status === 'SUSPENDED' ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <Ban className="h-4 w-4 text-amber-600" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive"
                        onClick={() => handleDelete(user)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                    No users found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
