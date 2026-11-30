import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { db, type Company, type User } from '@/src/lib/db';
import {
  auth,
  formatPhoneToEmail,
  normalizePhone,
  firestore,
  sanitizeFirestorePayload,
} from '@/src/lib/firebase';
import { createUserWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { useAuthStore } from '@/src/store/useAuthStore';
import { ensureDefaultAccounts } from '@/src/lib/accounting';
import { recordAuditLog } from '@/src/lib/audit';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Label } from '@/src/components/ui/label';
import { toast } from 'sonner';
import { Building2, Lock, Phone, User as UserIcon, Mail } from 'lucide-react';
import { motion } from 'motion/react';

export default function Register() {
  const [formData, setFormData] = useState({
    fullName: '',
    phone: '',
    recoveryEmail: '',
    companyName: '',
    password: '',
    confirmPassword: '',
  });
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!navigator.onLine) {
      toast.error('An active internet connection is required to create a new business account.');
      return;
    }

    if (formData.password !== formData.confirmPassword) {
      toast.error('Passwords do not match.');
      return;
    }

    if (formData.password.length < 8) {
      toast.error('Password must be at least 8 characters long.');
      return;
    }

    const normalizedPhone = normalizePhone(formData.phone);
    if (normalizedPhone.length < 9) {
      toast.error('Please enter a valid phone number.');
      return;
    }

    setIsLoading(true);
    try {
      const phoneEmail = formatPhoneToEmail(normalizedPhone);
      const userCredential = await createUserWithEmailAndPassword(auth, phoneEmail, formData.password);
      await updateProfile(userCredential.user, { displayName: formData.fullName.trim() });
      const userUid = userCredential.user.uid;

      const companyId = crypto.randomUUID();
      const now = new Date();

      const companyData: Company = {
        id: companyId,
        name: formData.companyName.trim(),
        email: formData.recoveryEmail.trim(),
        phone: normalizedPhone,
        currency: 'ETB',
        taxRate: 0,
        defaultDiscountRate: 0,
        allowedModules: ['pos', 'inventory', 'hr', 'loans', 'expenses', 'purchases', 'accounting', 'payroll'],
        ownerUid: userUid,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      const userData: User = {
        id: userUid,
        firebaseUid: userUid,
        companyId,
        fullName: formData.fullName.trim(),
        phone: normalizedPhone,
        email: phoneEmail,
        recoveryEmail: formData.recoveryEmail.trim() || undefined,
        role: 'COMPANY_ADMIN',
        permissions: ['pos', 'inventory', 'hr', 'sales', 'loans', 'purchases', 'accounting', 'payroll'],
        status: 'ACTIVE',
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      // Write company first (with ownerUid == caller UID) so security rules verify ownership for user creation
      await setDoc(doc(firestore, 'companies', companyId), {
        ...sanitizeFirestorePayload(companyData),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(firestore, 'users', userUid), {
        ...sanitizeFirestorePayload(userData),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await db.companies.put(companyData);
      await db.users.put(userData);
      await ensureDefaultAccounts(companyId);

      await recordAuditLog({
        companyId,
        actor: userData,
        action: 'COMPANY_REGISTERED',
        entityType: 'COMPANY',
        entityId: companyId,
        summary: `Registered company "${companyData.name}" with owner ${userData.fullName}`,
      });

      useAuthStore.getState().setAuth(userData, companyData);
      toast.success('Business workspace created successfully.');
      navigate('/');
    } catch (error: any) {
      if (error?.code === 'auth/email-already-in-use') {
        toast.error('This phone number is already registered. Please sign in instead.');
      } else if (error?.code === 'auth/weak-password') {
        toast.error('Password is too weak. Choose a stronger password.');
      } else {
        toast.error('Registration failed: ' + (error instanceof Error ? error.message : 'Unknown error'));
      }
      console.error('Registration error:', error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-muted/40 py-8 px-4 sm:px-8 flex items-center justify-center">
      <div className="max-w-md mx-auto w-full">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
        >
          <div className="mb-6 flex flex-col items-center justify-center gap-2 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
              <Building2 className="h-7 w-7" />
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground">Ulee ERP</h1>
            <p className="text-sm text-muted-foreground">Create your secure company workspace</p>
          </div>

          <Card className="border shadow-lg">
            <CardHeader>
              <CardTitle className="text-2xl">Create Account</CardTitle>
              <CardDescription>
                Register your business profile and administrator credentials.
              </CardDescription>
            </CardHeader>
            <form onSubmit={handleRegister}>
              <CardContent className="space-y-4 pt-1">
                <div className="space-y-2">
                  <Label htmlFor="fullName">Full Name</Label>
                  <div className="relative">
                    <UserIcon className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="fullName"
                      placeholder="Abebe Kebede"
                      className="pl-10 h-11"
                      value={formData.fullName}
                      onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="phone">Phone Number</Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="phone"
                      type="tel"
                      placeholder="+2519..."
                      className="pl-10 h-11"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="recoveryEmail">Business / Recovery Email (Optional)</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="recoveryEmail"
                      type="email"
                      placeholder="owner@business.com"
                      className="pl-10 h-11"
                      value={formData.recoveryEmail}
                      onChange={(e) => setFormData({ ...formData, recoveryEmail: e.target.value })}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="companyName">Company / Business Name</Label>
                  <div className="relative">
                    <Building2 className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="companyName"
                      placeholder="Addis Trading PLC"
                      className="pl-10 h-11"
                      value={formData.companyName}
                      onChange={(e) => setFormData({ ...formData, companyName: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="password">Password (min 8)</Label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="password"
                        type="password"
                        placeholder="••••••••"
                        className="pl-10 h-11"
                        value={formData.password}
                        onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                        required
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="confirmPassword">Confirm</Label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="confirmPassword"
                        type="password"
                        placeholder="••••••••"
                        className="pl-10 h-11"
                        value={formData.confirmPassword}
                        onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                        required
                      />
                    </div>
                  </div>
                </div>
              </CardContent>
              <CardFooter className="flex flex-col gap-4 border-t pt-6 pb-6">
                <Button type="submit" className="w-full h-11 text-base font-semibold" disabled={isLoading}>
                  {isLoading ? 'Creating Workspace...' : 'Create Company Account'}
                </Button>
                <div className="text-center text-sm text-muted-foreground">
                  Already have an account?{' '}
                  <Link to="/login" className="text-primary font-semibold hover:underline">
                    Sign in
                  </Link>
                </div>
              </CardFooter>
            </form>
          </Card>

          <div className="mt-6 text-center text-xs text-muted-foreground">
            &copy; {new Date().getFullYear()} Ulee ERP. Secured with Firebase Authentication.
          </div>
        </motion.div>
      </div>
    </div>
  );
}
