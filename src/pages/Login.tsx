import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { db, type Company, type User } from '@/src/lib/db';
import {
  auth,
  firestore,
  resolveLoginIdentifier,
  sendUserPasswordReset,
  sanitizeFirestorePayload,
} from '@/src/lib/firebase';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  doc,
  getDoc,
  collection,
  query,
  where,
  getDocs,
  serverTimestamp,
  setDoc,
  deleteDoc,
} from 'firebase/firestore';
import { useAuthStore } from '@/src/store/useAuthStore';
import { ensureDefaultAccounts } from '@/src/lib/accounting';
import { recordAuditLog } from '@/src/lib/audit';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Label } from '@/src/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/src/components/ui/dialog';
import { toast } from 'sonner';
import { Building2, Lock, Phone, KeyRound, WifiOff } from 'lucide-react';
import { motion } from 'motion/react';

function normalizeCloudDates(raw: Record<string, any>): Record<string, any> {
  const out = { ...raw };
  delete out.passwordHash;
  delete out.password;
  delete out.secret;
  for (const key of ['createdAt', 'updatedAt', 'lastLoginAt']) {
    const val = out[key];
    if (val && typeof val.toDate === 'function') {
      out[key] = val.toDate();
    } else if (val && typeof val.seconds === 'number') {
      out[key] = new Date(val.seconds * 1000);
    }
  }
  if (!out.createdAt) out.createdAt = new Date();
  return out;
}

export default function Login() {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isResetOpen, setIsResetOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [isSendingReset, setIsSendingReset] = useState(false);

  const setAuth = useAuthStore((state) => state.setAuth);
  const navigate = useNavigate();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      toast.error('Please enter your phone number (or email) and password.');
      return;
    }

    if (!navigator.onLine) {
      toast.error('An active internet connection is required to sign in and verify your Firebase session.');
      return;
    }

    setIsLoading(true);
    try {
      const { email, normalizedPhone } = resolveLoginIdentifier(identifier);
      const userCredential = await signInWithEmailAndPassword(auth, email, password);
      const fbUser = userCredential.user;

      setIsSyncing(true);

      // Verified bootstrap Super Admin check
      if (fbUser.email === 'dubadida90@gmail.com') {
        if (!fbUser.emailVerified) {
          await signOut(auth);
          toast.error('Please verify your administrator email address before signing in.');
          return;
        }
        await setDoc(
          doc(firestore, 'admins', fbUser.uid),
          {
            uid: fbUser.uid,
            email: fbUser.email,
            grantedBy: 'verified-bootstrap',
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
      }

      // Fetch user document by Firebase UID
      const userSnap = await getDoc(doc(firestore, 'users', fbUser.uid));
      let userData: User | null = null;

      if (userSnap.exists()) {
        userData = normalizeCloudDates({ id: userSnap.id, ...userSnap.data() }) as User;
      } else {
        // Legacy account migration: find doc matching verified Firebase Auth email
        const legacyQ = query(
          collection(firestore, 'users'),
          where('email', '==', fbUser.email || email)
        );
        const legacySnap = await getDocs(legacyQ);

        if (!legacySnap.empty) {
          const legacyDoc = legacySnap.docs[0];
          const cleanLegacy = normalizeCloudDates({ ...legacyDoc.data() });
          const migratedUser: User = {
            ...(cleanLegacy as User),
            id: fbUser.uid,
            firebaseUid: fbUser.uid,
            status: (cleanLegacy.status as User['status']) || 'ACTIVE',
            lastLoginAt: new Date(),
            createdAt: cleanLegacy.createdAt || new Date(),
            updatedAt: new Date(),
          };
          await setDoc(doc(firestore, 'users', fbUser.uid), {
            ...sanitizeFirestorePayload(migratedUser),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (legacyDoc.id !== fbUser.uid) {
            try {
              await deleteDoc(doc(firestore, 'users', legacyDoc.id));
            } catch {
              // Non-fatal if cleanup restricted
            }
          }
          userData = migratedUser;
        } else if (fbUser.email === 'dubadida90@gmail.com' && fbUser.emailVerified) {
          // Initialize first-time verified Super Admin profile
          const adminProfile: User = {
            id: fbUser.uid,
            firebaseUid: fbUser.uid,
            fullName: fbUser.displayName || 'System Administrator',
            email: fbUser.email,
            phone: normalizedPhone || '0000000000',
            role: 'SUPER_ADMIN',
            permissions: ['pos', 'inventory', 'hr', 'sales', 'loans', 'purchases', 'accounting', 'payroll'],
            status: 'ACTIVE',
            lastLoginAt: new Date(),
            createdAt: new Date(),
          };
          await setDoc(doc(firestore, 'users', fbUser.uid), {
            ...sanitizeFirestorePayload(adminProfile),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          userData = adminProfile;
        }
      }

      if (!userData) {
        await signOut(auth);
        toast.error('No active ERP profile is linked to this account. Contact your company administrator.');
        return;
      }

      if (userData.status === 'SUSPENDED') {
        await signOut(auth);
        toast.error('This account is suspended. Please contact your administrator.');
        return;
      }

      await setDoc(
        doc(firestore, 'users', fbUser.uid),
        {
          lastLoginAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await db.users.put(userData);

      let company: Company | null = null;
      if (userData.role === 'SUPER_ADMIN') {
        const compSnap = await getDocs(collection(firestore, 'companies'));
        for (const cDoc of compSnap.docs) {
          const c = normalizeCloudDates({ id: cDoc.id, ...cDoc.data() }) as Company;
          await db.companies.put(c);
        }
      } else if (userData.companyId) {
        const compSnap = await getDoc(doc(firestore, 'companies', userData.companyId));
        if (compSnap.exists()) {
          company = normalizeCloudDates({ id: compSnap.id, ...compSnap.data() }) as Company;
          if (company.status === 'SUSPENDED') {
            await signOut(auth);
            toast.error('Your company workspace is currently suspended.');
            return;
          }
          await db.companies.put(company);
          await ensureDefaultAccounts(company.id!);
        }
      }

      await recordAuditLog({
        companyId: company?.id || 'SYSTEM',
        actor: userData,
        action: 'USER_LOGIN',
        entityType: 'USER',
        entityId: userData.id!,
        summary: `${userData.fullName} signed in via Firebase Authentication`,
      });

      setAuth(userData, company);
      toast.success(`Welcome back, ${userData.fullName}`);
      navigate('/');
    } catch (error: any) {
      const code = error?.code || '';
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found'
      ) {
        toast.error(
          'Invalid credentials. If you migrated from an older version, use Password Reset or ask your administrator to re-provision your account.'
        );
      } else if (code === 'auth/too-many-requests') {
        toast.error('Too many failed sign-in attempts. Please wait a moment or reset your password.');
      } else {
        toast.error(error?.message || 'Sign in failed. Please check your credentials.');
      }
      console.error('Login error:', error);
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  };

  const handlePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetEmail.trim()) return;
    setIsSendingReset(true);
    try {
      const targetEmail = resetEmail.includes('@')
        ? resetEmail.trim().toLowerCase()
        : resolveLoginIdentifier(resetEmail).email;

      if (targetEmail.endsWith('@hullee.app')) {
        toast.info(
          'Phone-only accounts do not receive external email resets. Please ask your Company Admin to reset your access or use your registered recovery email.'
        );
        setIsSendingReset(false);
        return;
      }

      await sendUserPasswordReset(targetEmail);
      toast.success(`Password reset link sent to ${targetEmail}`);
      setIsResetOpen(false);
      setResetEmail('');
    } catch (err: any) {
      toast.error(err?.message || 'Could not send password reset email');
    } finally {
      setIsSendingReset(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="w-full max-w-md"
      >
        <div className="mb-8 flex flex-col items-center justify-center gap-2 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Building2 className="h-7 w-7" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground">Ulee ERP</h1>
          <p className="text-sm text-muted-foreground">Retail POS, Inventory, Finance & HR Platform</p>
        </div>

        <Card className="border shadow-lg overflow-hidden">
          <CardHeader className="space-y-1">
            <CardTitle className="text-2xl">Sign in</CardTitle>
            <CardDescription>
              Sign in with your registered phone number or administrator email.
            </CardDescription>
          </CardHeader>
          <form onSubmit={handleLogin}>
            <CardContent className="space-y-4">
              {typeof navigator !== 'undefined' && !navigator.onLine && (
                <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <WifiOff className="h-4 w-4 shrink-0" />
                  <span>You are offline. Signing into a new session requires internet access.</span>
                </div>
              )}

              {isSyncing ? (
                <div className="py-8 flex flex-col items-center gap-4 text-center">
                  <div className="h-10 w-10 border-4 border-primary border-t-transparent rounded-full animate-spin" />
                  <div className="space-y-1">
                    <p className="font-semibold text-primary">Synchronizing Workspace...</p>
                    <p className="text-xs text-muted-foreground">Loading your company permissions and ledger</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="identifier">Phone Number or Email</Label>
                    <div className="relative">
                      <Phone className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="identifier"
                        type="text"
                        placeholder="+2519... or admin@domain.com"
                        className="pl-10 h-11"
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        autoComplete="username"
                        required
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password">Password</Label>
                      <button
                        type="button"
                        onClick={() => setIsResetOpen(true)}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="password"
                        type="password"
                        placeholder="••••••••"
                        className="pl-10 h-11"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="current-password"
                        required
                      />
                    </div>
                  </div>
                </>
              )}
            </CardContent>
            {!isSyncing && (
              <CardFooter className="flex flex-col gap-4">
                <Button type="submit" className="w-full h-11 text-base font-semibold" disabled={isLoading}>
                  {isLoading ? 'Authenticating...' : 'Sign In'}
                </Button>
                <div className="text-center text-sm text-muted-foreground">
                  New business?{' '}
                  <Link to="/register" className="text-primary font-semibold hover:underline">
                    Create Company Account
                  </Link>
                </div>
              </CardFooter>
            )}
          </form>
        </Card>

        <div className="mt-6 text-center text-xs text-muted-foreground">
          <p>&copy; {new Date().getFullYear()} Ulee ERP. Secured with Firebase Authentication.</p>
        </div>
      </motion.div>

      <Dialog open={isResetOpen} onOpenChange={setIsResetOpen}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-primary" />
              Reset Password / Account Migration
            </DialogTitle>
            <DialogDescription>
              Enter your recovery email address to receive a Firebase password reset link. Staff accounts using phone-only login should contact their Company Administrator to reset access.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePasswordReset} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="reset-email">Recovery Email</Label>
              <Input
                id="reset-email"
                type="email"
                placeholder="you@company.com"
                value={resetEmail}
                onChange={(e) => setResetEmail(e.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIsResetOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isSendingReset}>
                {isSendingReset ? 'Sending...' : 'Send Reset Link'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
