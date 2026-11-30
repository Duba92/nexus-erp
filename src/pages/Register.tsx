import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  auth,
  formatPhoneToEmail,
  normalizePhone,
  signInWithGooglePopup,
  getFriendlyAuthError,
} from '@/src/lib/firebase';
import { createCompanyWorkspaceForUser, resolveExistingWorkspaceSession } from '@/src/lib/authSession';
import { createUserWithEmailAndPassword, signOut, updateProfile, type User as FirebaseUser } from 'firebase/auth';
import { useAuthStore } from '@/src/store/useAuthStore';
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
import { Building2, Lock, Phone, User as UserIcon, Mail, AlertTriangle } from 'lucide-react';
import { motion } from 'motion/react';

function GoogleMark() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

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
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [providerDisabledNotice, setProviderDisabledNotice] = useState(false);
  const [pendingGoogleUser, setPendingGoogleUser] = useState<FirebaseUser | null>(null);
  const [googleDetails, setGoogleDetails] = useState({
    fullName: '',
    phone: '',
    companyName: '',
  });

  const navigate = useNavigate();

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setProviderDisabledNotice(false);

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

      const { user, company } = await createCompanyWorkspaceForUser({
        fbUser: userCredential.user,
        fullName: formData.fullName.trim(),
        phone: normalizedPhone,
        companyName: formData.companyName.trim(),
        recoveryEmail: formData.recoveryEmail.trim(),
      });

      useAuthStore.getState().setAuth(user, company);
      toast.success('Business workspace created successfully.');
      navigate('/');
    } catch (error: any) {
      const code = error?.code || '';
      if (code === 'auth/operation-not-allowed') {
        setProviderDisabledNotice(true);
      }
      toast.error(getFriendlyAuthError(error, 'register'));
      console.error('Registration error:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleRegister = async () => {
    if (!navigator.onLine) {
      toast.error('An active internet connection is required to register with Google.');
      return;
    }

    setIsGoogleLoading(true);
    try {
      const cred = await signInWithGooglePopup();
      const fbUser = cred.user;
      const resolution = await resolveExistingWorkspaceSession(fbUser);

      if (resolution.status === 'authenticated') {
        useAuthStore.getState().setAuth(resolution.user, resolution.company);
        toast.success(`Welcome back, ${resolution.user.fullName}`);
        navigate('/');
        return;
      }

      if (resolution.status === 'unverified-admin') {
        await signOut(auth);
        toast.error('Please verify your administrator email address before signing in.');
        return;
      }

      if (resolution.status === 'suspended') {
        await signOut(auth);
        toast.error('This account is suspended. Please contact your administrator.');
        return;
      }

      if (resolution.status === 'suspended-company') {
        await signOut(auth);
        toast.error('Your company workspace is currently suspended.');
        return;
      }

      // New Google user -> complete workspace creation
      const prefilledPhone = normalizePhone(formData.phone);
      const prefilledCompany = formData.companyName.trim();
      const prefilledName = formData.fullName.trim() || fbUser.displayName || '';

      if (prefilledCompany && prefilledPhone.length >= 9) {
        const { user, company } = await createCompanyWorkspaceForUser({
          fbUser,
          fullName: prefilledName || 'Workspace Owner',
          phone: prefilledPhone,
          companyName: prefilledCompany,
          recoveryEmail: formData.recoveryEmail.trim() || fbUser.email || '',
        });
        useAuthStore.getState().setAuth(user, company);
        toast.success('Business workspace created with Google.');
        navigate('/');
        return;
      }

      setGoogleDetails({
        fullName: prefilledName,
        phone: formData.phone.trim(),
        companyName: prefilledCompany,
      });
      setPendingGoogleUser(fbUser);
    } catch (error: any) {
      toast.error(getFriendlyAuthError(error, 'register'));
      console.error('Google registration error:', error);
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleCompleteGoogleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingGoogleUser) return;

    const normalizedPhone = normalizePhone(googleDetails.phone);
    if (normalizedPhone.length < 9) {
      toast.error('Please enter a valid phone number.');
      return;
    }
    if (!googleDetails.companyName.trim()) {
      toast.error('Company / Business Name is required.');
      return;
    }

    setIsGoogleLoading(true);
    try {
      const { user, company } = await createCompanyWorkspaceForUser({
        fbUser: pendingGoogleUser,
        fullName: googleDetails.fullName.trim() || pendingGoogleUser.displayName || 'Workspace Owner',
        phone: normalizedPhone,
        companyName: googleDetails.companyName.trim(),
        recoveryEmail: pendingGoogleUser.email || undefined,
      });

      useAuthStore.getState().setAuth(user, company);
      setPendingGoogleUser(null);
      toast.success('Business workspace created successfully.');
      navigate('/');
    } catch (error: any) {
      toast.error(getFriendlyAuthError(error, 'register'));
      console.error('Google workspace setup error:', error);
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleCancelGoogleSetup = async () => {
    setPendingGoogleUser(null);
    try {
      await signOut(auth);
    } catch {
      // Ignore sign-out errors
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
                Register with Google or create phone-based administrator credentials.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0">
              {providerDisabledNotice && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">Email/Password sign-up is disabled in Firebase</p>
                    <p>
                      Use <strong>Continue with Google</strong> below right away, or enable{' '}
                      <strong>Email/Password</strong> under{' '}
                      <span className="font-medium">Firebase Console &rarr; Authentication &rarr; Sign-in method</span>.
                    </p>
                  </div>
                </div>
              )}

              <Button
                type="button"
                className="w-full h-11 font-semibold gap-2.5 bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm"
                onClick={handleGoogleRegister}
                disabled={isLoading || isGoogleLoading}
              >
                <GoogleMark />
                {isGoogleLoading ? 'Connecting with Google...' : 'Continue with Google (Recommended)'}
              </Button>

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-border" />
                <span className="mx-3 shrink-0 text-xs uppercase tracking-wider text-muted-foreground">
                  Or phone & password
                </span>
                <div className="flex-grow border-t border-border" />
              </div>
            </CardContent>

            <form onSubmit={handleRegister}>
              <CardContent className="space-y-4 pt-0">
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
                <Button
                  type="submit"
                  className="w-full h-11 text-base font-semibold"
                  disabled={isLoading || isGoogleLoading}
                >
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

      <Dialog
        open={Boolean(pendingGoogleUser)}
        onOpenChange={(open) => {
          if (!open) void handleCancelGoogleSetup();
        }}
      >
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Complete Workspace Setup</DialogTitle>
            <DialogDescription>
              Signed in as {pendingGoogleUser?.email}. Enter your business name and phone number to initialize your company workspace.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCompleteGoogleSetup} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="google-fullName">Full Name</Label>
              <Input
                id="google-fullName"
                placeholder="Abebe Kebede"
                value={googleDetails.fullName}
                onChange={(e) => setGoogleDetails({ ...googleDetails, fullName: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="google-phone">Phone Number</Label>
              <Input
                id="google-phone"
                type="tel"
                placeholder="+2519..."
                value={googleDetails.phone}
                onChange={(e) => setGoogleDetails({ ...googleDetails, phone: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="google-company">Company / Business Name</Label>
              <Input
                id="google-company"
                placeholder="Addis Trading PLC"
                value={googleDetails.companyName}
                onChange={(e) => setGoogleDetails({ ...googleDetails, companyName: e.target.value })}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleCancelGoogleSetup}>
                Cancel
              </Button>
              <Button type="submit" disabled={isGoogleLoading}>
                {isGoogleLoading ? 'Creating Workspace...' : 'Create Workspace'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

