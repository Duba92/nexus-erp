import { initializeApp, deleteApp, getApp, getApps } from 'firebase/app';
import {
  getAuth,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  browserLocalPersistence,
  setPersistence,
  GoogleAuthProvider,
  signInWithPopup,
  type UserCredential,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  Timestamp,
} from 'firebase/firestore';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);

if (typeof window !== 'undefined') {
  setPersistence(auth, browserLocalPersistence).catch((err) => {
    console.warn('Auth persistence setup warning:', err);
  });

  const appCheckSiteKey = import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY;
  if (appCheckSiteKey) {
    try {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(appCheckSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    } catch (err) {
      console.warn('Firebase App Check initialization warning:', err);
    }
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  try {
    await getDocFromServer(doc(firestore, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

const FORBIDDEN_SECRET_KEYS = new Set(['passwordHash', 'password', 'secret']);

export function sanitizeFirestorePayload<T extends Record<string, any>>(data: T): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (FORBIDDEN_SECRET_KEYS.has(key)) continue;
    if (value === undefined || value === null) continue;
    if (value instanceof Date) {
      clean[key] = Timestamp.fromDate(value);
    } else if (Array.isArray(value)) {
      clean[key] = value.map((item) =>
        item && typeof item === 'object' && !(item instanceof Date) && !(item instanceof Timestamp)
          ? sanitizeFirestorePayload(item)
          : item instanceof Date
          ? Timestamp.fromDate(item)
          : item
      );
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export const normalizePhone = (phone: string): string => {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 10) {
    digits = '251' + digits.substring(1);
  }
  if (digits.length === 9 && (digits.startsWith('9') || digits.startsWith('7'))) {
    digits = '251' + digits;
  }
  return digits;
};

export const formatPhoneToEmail = (phone: string): string => {
  const cleanPhone = normalizePhone(phone);
  return `${cleanPhone}@hullee.app`;
};

export const resolveLoginIdentifier = (identifier: string): { email: string; normalizedPhone: string; isDirectEmail: boolean } => {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) {
    return {
      email: trimmed.toLowerCase(),
      normalizedPhone: '',
      isDirectEmail: true,
    };
  }
  const normalizedPhone = normalizePhone(trimmed);
  return {
    email: `${normalizedPhone}@hullee.app`,
    normalizedPhone,
    isDirectEmail: false,
  };
};

export const sendUserPasswordReset = async (email: string): Promise<void> => {
  await sendPasswordResetEmail(auth, email.trim().toLowerCase());
};

/**
 * Creates a new Firebase Auth user using a secondary app instance.
 * This prevents the current admin user from being signed out.
 */
export const createSecondaryAuthUser = async (identifier: string, password: string): Promise<string> => {
  try {
    const existingApp = getApp('SecondaryApp');
    if (existingApp) {
      await deleteApp(existingApp);
    }
  } catch {
    // Expected if SecondaryApp does not exist
  }

  const secondaryApp = initializeApp(firebaseConfig, 'SecondaryApp');
  const secondaryAuth = getAuth(secondaryApp);
  const { email } = resolveLoginIdentifier(identifier);

  try {
    const userCredential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    const uid = userCredential.user.uid;
    await secondaryAuth.signOut();
    await deleteApp(secondaryApp);
    return uid;
  } catch (error) {
    try {
      await deleteApp(secondaryApp);
    } catch {
      // Ignore cleanup errors
    }
    throw error;
  }
};

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGooglePopup = async (): Promise<UserCredential> => {
  return signInWithPopup(auth, googleProvider);
};

export type AuthErrorContext = 'login' | 'register' | 'provision';

export const getFriendlyAuthError = (
  error: unknown,
  context: AuthErrorContext = 'login'
): string => {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code || '')
    : '';
  const message = error instanceof Error ? error.message : String(error || '');

  if (code === 'auth/operation-not-allowed' || message.includes('auth/operation-not-allowed')) {
    if (context === 'provision') {
      return 'Email/Password sign-in is disabled in Firebase Authentication. Enable the Email/Password provider in Firebase Console (Authentication -> Sign-in method) to provision phone/password accounts.';
    }
    return 'Email/Password sign-in is disabled on this Firebase project. Use "Continue with Google" or enable Email/Password in Firebase Console (Authentication -> Sign-in method).';
  }

  switch (code) {
    case 'auth/email-already-in-use':
      return 'This phone number or email is already registered. Please sign in instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Choose a stronger password (at least 8 characters).';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Account not found or password incorrect. Since email/password sign-in requires Firebase Console configuration, please use "Continue with Google" or create a new company account.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a moment or reset your password.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in popup was closed before completing.';
    case 'auth/popup-blocked':
      return 'Google sign-in popup was blocked by your browser. Please allow popups and try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Authentication -> Settings -> Authorized domains.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email under a different sign-in provider.';
    default: {
      if (message.startsWith('{') && message.includes('"error"')) {
        try {
          const parsed = JSON.parse(message) as { error?: string };
          if (parsed.error) return parsed.error;
        } catch {
          // Fallback to raw message
        }
      }
      return message || 'Authentication failed. Please try again.';
    }
  }
};

