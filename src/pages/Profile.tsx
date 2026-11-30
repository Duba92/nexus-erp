import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { auth } from '@/src/lib/firebase';
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from 'firebase/auth';
import { syncWrite } from '@/src/lib/syncQueue';
import { recordAuditLog } from '@/src/lib/audit';
import { safeFormatDate } from '@/src/lib/pdf';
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
import { Shield, Save, LogOut, Clock, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/src/components/ui/badge';

export default function Profile() {
  const { currentUser, currentCompany, updateUser, logout } = useAuthStore();
  const navigate = useNavigate();

  const [profileForm, setProfileForm] = useState({
    fullName: currentUser?.fullName || '',
    recoveryEmail: currentUser?.recoveryEmail || '',
    address: currentUser?.address || '',
  });
  const [passwordData, setPasswordData] = useState({ current: '', new: '', confirm: '' });
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser?.id) return;
    const trimmedName = profileForm.fullName.trim();
    if (!trimmedName) {
      toast.error('Full name is required.');
      return;
    }

    setIsSavingProfile(true);
    try {
      const updates = {
        fullName: trimmedName,
        recoveryEmail: profileForm.recoveryEmail.trim() || undefined,
        address: profileForm.address.trim() || undefined,
        updatedAt: new Date(),
      };

      await db.users.update(currentUser.id, updates);
      await syncWrite({
        companyId: currentCompany?.id || currentUser.companyId || 'SYSTEM',
        collection: 'users',
        docId: currentUser.id,
        operation: 'UPDATE',
        payload: updates,
      });

      const updated = { ...currentUser, ...updates };
      updateUser(updated);

      await recordAuditLog({
        companyId: currentCompany?.id || currentUser.companyId || 'SYSTEM',
        actor: currentUser,
        action: 'PROFILE_UPDATED',
        entityType: 'USER',
        entityId: currentUser.id,
        summary: `Updated personal profile (${trimmedName})`,
      });

      toast.success('Profile updated');
    } catch (err) {
      console.error(err);
      toast.error('Failed to update profile');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;

    if (passwordData.new.length < 8) {
      toast.error('New password must be at least 8 characters long.');
      return;
    }
    if (passwordData.new !== passwordData.confirm) {
      toast.error('New passwords do not match.');
      return;
    }

    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.email) {
      toast.error('Active Firebase Authentication session is required to change your password.');
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const credential = EmailAuthProvider.credential(fbUser.email, passwordData.current);
      await reauthenticateWithCredential(fbUser, credential);
      await updatePassword(fbUser, passwordData.new);

      if (currentUser.id) {
        await db.users.update(currentUser.id, {
          mustChangePassword: false,
          updatedAt: new Date(),
        });
        await syncWrite({
          companyId: currentCompany?.id || currentUser.companyId || 'SYSTEM',
          collection: 'users',
          docId: currentUser.id,
          operation: 'UPDATE',
          payload: { mustChangePassword: false },
        });
        updateUser({ ...currentUser, mustChangePassword: false });
      }

      await recordAuditLog({
        companyId: currentCompany?.id || currentUser.companyId || 'SYSTEM',
        actor: currentUser,
        action: 'PASSWORD_CHANGED',
        entityType: 'USER',
        entityId: currentUser.id || fbUser.uid,
        summary: 'User updated account password via reauthenticated Firebase Auth session',
      });

      toast.success('Password updated securely');
      setPasswordData({ current: '', new: '', confirm: '' });
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        toast.error('Current password is incorrect.');
      } else if (code === 'auth/requires-recent-login') {
        toast.error('Please sign out and sign in again before changing your password.');
      } else if (code === 'auth/weak-password') {
        toast.error('Password is too weak. Choose a stronger passphrase.');
      } else {
        console.error(err);
        toast.error(err?.message || 'Failed to update password');
      }
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6 text-foreground">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-primary">Profile & Security</h1>
          <p className="text-muted-foreground">Manage your account details, Firebase password, and active session.</p>
        </div>
        <Button variant="outline" onClick={handleLogout} className="gap-2 text-destructive border-destructive/30 hover:bg-destructive/10 self-start">
          <LogOut className="h-4 w-4" />
          Sign Out
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Personal Details</CardTitle>
          <CardDescription>Your identity and role within {currentCompany?.name || 'Nexus ERP'}.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex flex-wrap items-center gap-4 p-4 rounded-xl bg-muted/40 border">
            <div className="h-14 w-14 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold text-xl">
              {currentUser?.fullName?.charAt(0) || 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="font-bold text-lg truncate">{currentUser?.fullName}</h3>
              <p className="text-sm text-muted-foreground truncate">
                {currentUser?.phone || currentUser?.email}
              </p>
              <div className="flex flex-wrap gap-2 mt-2">
                <Badge variant="outline" className="uppercase text-[10px]">
                  {currentUser?.role}
                </Badge>
                <Badge
                  variant={currentUser?.status === 'SUSPENDED' ? 'destructive' : 'secondary'}
                  className="uppercase text-[10px]"
                >
                  {currentUser?.status || 'ACTIVE'}
                </Badge>
              </div>
            </div>
            <div className="text-right text-xs text-muted-foreground space-y-1">
              <div className="flex items-center justify-end gap-1">
                <Clock className="h-3.5 w-3.5" />
                <span>Last login: {safeFormatDate(currentUser?.lastLoginAt, 'MMM dd, yyyy HH:mm')}</span>
              </div>
              <div>UID: {auth.currentUser?.uid?.slice(0, 12) || currentUser?.id?.slice(0, 12)}...</div>
            </div>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="fullName">Full Name</Label>
                <Input
                  id="fullName"
                  value={profileForm.fullName}
                  onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="recoveryEmail">Recovery Email (optional)</Label>
                <Input
                  id="recoveryEmail"
                  type="email"
                  value={profileForm.recoveryEmail}
                  onChange={(e) => setProfileForm({ ...profileForm, recoveryEmail: e.target.value })}
                  placeholder="name@company.com"
                />
              </div>
              <div className="grid gap-2 sm:col-span-2">
                <Label htmlFor="address">Address</Label>
                <Input
                  id="address"
                  value={profileForm.address}
                  onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                  placeholder="City / Subcity"
                />
              </div>
            </div>
            <Button type="submit" disabled={isSavingProfile} className="gap-2">
              <Save className="h-4 w-4" />
              {isSavingProfile ? 'Saving...' : 'Save Profile'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-primary" />
            Password Management
          </CardTitle>
          <CardDescription>
            Reauthenticates with Firebase Authentication before updating your credentials. Minimum 8 characters.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleChangePassword} className="space-y-4">
            <div className="grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="currentPassword">Current Password</Label>
                <Input
                  id="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={passwordData.current}
                  onChange={(e) => setPasswordData({ ...passwordData, current: e.target.value })}
                  required
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="newPassword">New Password</Label>
                  <Input
                    id="newPassword"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    value={passwordData.new}
                    onChange={(e) => setPasswordData({ ...passwordData, new: e.target.value })}
                    required
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="confirmPassword">Confirm New Password</Label>
                  <Input
                    id="confirmPassword"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    value={passwordData.confirm}
                    onChange={(e) => setPasswordData({ ...passwordData, confirm: e.target.value })}
                    required
                  />
                </div>
              </div>
            </div>
            <Button type="submit" disabled={isUpdatingPassword} className="w-full sm:w-auto gap-2">
              <KeyRound className="h-4 w-4" />
              {isUpdatingPassword ? 'Updating...' : 'Update Password'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
