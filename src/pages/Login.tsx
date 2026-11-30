import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  auth,
  resolveLoginIdentifier,
  sendUserPasswordReset,
  signInWithGooglePopup,
  normalizePhone,
  getFriendlyAuthError,
} from '@/src/lib/firebase';
import { createCompanyWorkspaceForUser, resolveExistingWorkspaceSession } from '@/src/lib/authSession';
import { signInWithEmailAndPassword, signOut, type User as FirebaseUser } from 'firebase/auth';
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
import { Building2, Lock, Phone, KeyRound, WifiOff, AlertTriangle } from 'lucide-react';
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

export default function Login() {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [providerDisabledNotice, setProviderDisabledNotice] = useState(false);
  const [isResetOpen, setIsResetOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [pendingGoogleUser, setPendingGoogleUser] = useState<FirebaseUser | null>(null);
  const [googleDetails, setGoogleDetails] = useState({
    fullName: '',
    phone: '',
    companyName: '',
  });

  const setAuth = useAuthStore((state) => state.setAuth);
  const navigate = useNavigate();

  const applySessionResolution = async (
    fbUser: FirebaseUser,
    fallbackPhone: string | undefined,
    allowOnboardingDialog: boolean
  ) => {
    const resolution = await resolveExistingWorkspaceSession(fbUser, fallbackPhone);

    if (resolution.status === 'authenticated') {
      setAuth(resolution.user, resolution.company);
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

    if (allowOnboardingDialog) {
      setGoogleDetails({
        fullName: fbUser.displayName || '',
        phone: '',
        companyName: '',
      });
      setPendingGoogleUser(fbUser);
      return;
    }

    await signOut(auth);
    toast.error('No active ERP profile is linked to this account. Contact your company administrator.');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setProviderDisabledNotice(false);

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
      setIsSyncing(true);
      await applySessionResolution(userCredential.user, normalizedPhone, false);
    } catch (error: any) {
      const code = error?.code || '';
      if (
        code === 'auth/operation-not-allowed' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found'
      ) {
        setProviderDisabledNotice(true);
      }
      toast.error(getFriendlyAuthError(error, 'login'));
      console.error('Login error:', error);
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  };

  const handleGoogleLogin = async () => {
    if (!navigator.onLine) {
      toast.error('An active internet connection is required to sign in with Google.');
      return;
    }

    setIsGoogleLoading(true);
    try {
      const userCredential = await signInWithGooglePopup();
      setIsSyncing(true);
      await applySessionResolution(userCredential.user, undefined, true);
    } catch (error: any) {
      toast.error(getFriendlyAuthError(error, 'login'));
      console.error('Google sign-in error:', error);
    } finally {
      setIsGoogleLoading(false);
      setIsSyncing(false);
    }
  };

  const handleCompleteGoogleOnboarding = async (e: React.FormEvent) => {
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

      setAuth(user, company);
      setPendingGoogleUser(null);
      toast.success('Business workspace created successfully.');
      navigate('/');
    } catch (error: any) {
      toast.error(getFriendlyAuthError(error, 'register'));
      console.error('Google onboarding error:', error);
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleCancelGoogleOnboarding = async () => {
    setPendingGoogleUser(null);
    try {
      await signOut(auth);
    } catch {
      // Ignore sign-out errors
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
      toast.error(getFriendlyAuthError(err, 'login'));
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
              Continue with Google or sign in with your registered phone number.
            </CardDescription>
          </CardHeader>

          {!isSyncing && (
            <CardContent className="space-y-4 pb-2">
              {typeof navigator !== 'undefined' && !navigator.onLine && (
                <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <WifiOff className="h-4 w-4 shrink-0" />
                  <span>You are offline. Signing into a new session requires internet access.</span>
                </div>
              )}

              {providerDisabledNotice && (
                <div className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">Sign-in failed (Invalid credentials or Email/Password disabled)</p>
                      <p>
                        Password login is not configured in this Firebase project. Click below to sign in instantly with Google.
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="w-full bg-primary text-primary-foreground hover:bg-primary/90 font-semibold mt-1"
                    onClick={handleGoogleLogin}
                    disabled={isGoogleLoading}
                  >
                    <GoogleMark />
                    {isGoogleLoading ? 'Connecting...' : 'Sign in instantly with Google'}
                  </Button>
                </div>
              )}

              <Button
                type="button"
                className="w-full h-11 font-semibold gap-2.5 bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm"
                onClick={handleGoogleLogin}
                disabled={isLoading || isGoogleLoading}
              >
                <GoogleMark />
                {isGoogleLoading ? 'Connecting with Google...' : 'Continue with Google (Recommended)'}
              </Button>

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-border" />
                <span className="mx-3 shrink-0 text-xs uppercase tracking-wider text-muted-foreground">
                  Or phone / email
                </span>
                <div className="flex-grow border-t border-border" />
              </div>
            </CardContent>
          )}

          <form onSubmit={handleLogin}>
            <CardContent className="space-y-4 pt-2">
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
                <Button
                  type="submit"
                  className="w-full h-11 text-base font-semibold"
                  disabled={isLoading || isGoogleLoading}
                >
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

      <Dialog
        open={Boolean(pendingGoogleUser)}
        onOpenChange={(open) => {
          if (!open) void handleCancelGoogleOnboarding();
        }}
      >
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Complete Company Registration</DialogTitle>
            <DialogDescription>
              Signed in as {pendingGoogleUser?.email}. No existing ERP workspace was found — enter your business details to create one now.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCompleteGoogleOnboarding} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="login-google-name">Full Name</Label>
              <Input
                id="login-google-name"
                placeholder="Abebe Kebede"
                value={googleDetails.fullName}
                onChange={(e) => setGoogleDetails({ ...googleDetails, fullName: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="login-google-phone">Phone Number</Label>
              <Input
                id="login-google-phone"
                type="tel"
                placeholder="+2519..."
                value={googleDetails.phone}
                onChange={(e) => setGoogleDetails({ ...googleDetails, phone: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="login-google-company">Company / Business Name</Label>
              <Input
                id="login-google-company"
                placeholder="Addis Trading PLC"
                value={googleDetails.companyName}
                onChange={(e) => setGoogleDetails({ ...googleDetails, companyName: e.target.value })}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleCancelGoogleOnboarding}>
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

