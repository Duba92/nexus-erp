import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { db, type Company, type User } from './db';
import {
  firestore,
  formatPhoneToEmail,
  handleFirestoreError,
  normalizePhone,
  OperationType,
  sanitizeFirestorePayload,
} from './firebase';
import { ensureDefaultAccounts } from './accounting';
import { recordAuditLog } from './audit';

const ALL_COMPANY_PERMISSIONS = [
  'pos',
  'inventory',
  'hr',
  'sales',
  'loans',
  'purchases',
  'accounting',
  'payroll',
];

const ALL_COMPANY_MODULES = [
  'pos',
  'inventory',
  'hr',
  'loans',
  'expenses',
  'purchases',
  'accounting',
  'payroll',
];

export function normalizeCloudDates(raw: Record<string, any>): Record<string, any> {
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

export type SessionResolutionResult =
  | { status: 'authenticated'; user: User; company: Company | null }
  | { status: 'needs-onboarding' }
  | { status: 'unverified-admin' }
  | { status: 'suspended' }
  | { status: 'suspended-company' };

function rethrowIfPermissionDenied(
  err: unknown,
  op: OperationType,
  path: string
): void {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  if (code === 'permission-denied' || msg.includes('Missing or insufficient permissions')) {
    handleFirestoreError(err, op, path);
  }
}

export async function resolveExistingWorkspaceSession(
  fbUser: FirebaseUser,
  fallbackPhone?: string
): Promise<SessionResolutionResult> {
  // Verified bootstrap Super Admin check
  if (fbUser.email === 'dubadida90@gmail.com') {
    if (!fbUser.emailVerified) {
      return { status: 'unverified-admin' };
    }
    try {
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
    } catch (err) {
      rethrowIfPermissionDenied(err, OperationType.WRITE, `admins/${fbUser.uid}`);
      throw err;
    }
  }

  let userSnap;
  try {
    userSnap = await getDoc(doc(firestore, 'users', fbUser.uid));
  } catch (err) {
    rethrowIfPermissionDenied(err, OperationType.GET, `users/${fbUser.uid}`);
    throw err;
  }

  let userData: User | null = null;

  if (userSnap.exists()) {
    userData = normalizeCloudDates({ id: userSnap.id, ...userSnap.data() }) as User;
  } else if (fbUser.email) {
    // Legacy account migration: find doc matching verified Firebase Auth email
    let legacySnap;
    try {
      const legacyQ = query(
        collection(firestore, 'users'),
        where('email', '==', fbUser.email)
      );
      legacySnap = await getDocs(legacyQ);
    } catch (err) {
      rethrowIfPermissionDenied(err, OperationType.LIST, 'users');
      throw err;
    }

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
      try {
        await setDoc(doc(firestore, 'users', fbUser.uid), {
          ...sanitizeFirestorePayload(migratedUser),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        rethrowIfPermissionDenied(err, OperationType.WRITE, `users/${fbUser.uid}`);
        throw err;
      }
      if (legacyDoc.id !== fbUser.uid) {
        try {
          await deleteDoc(doc(firestore, 'users', legacyDoc.id));
        } catch {
          // Non-fatal if cleanup restricted
        }
      }
      userData = migratedUser;
    } else if (fbUser.email === 'dubadida90@gmail.com' && fbUser.emailVerified) {
      const adminProfile: User = {
        id: fbUser.uid,
        firebaseUid: fbUser.uid,
        fullName: fbUser.displayName || 'System Administrator',
        email: fbUser.email,
        phone: fallbackPhone || '0000000000',
        role: 'SUPER_ADMIN',
        permissions: ALL_COMPANY_PERMISSIONS,
        status: 'ACTIVE',
        lastLoginAt: new Date(),
        createdAt: new Date(),
      };
      try {
        await setDoc(doc(firestore, 'users', fbUser.uid), {
          ...sanitizeFirestorePayload(adminProfile),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        rethrowIfPermissionDenied(err, OperationType.CREATE, `users/${fbUser.uid}`);
        throw err;
      }
      userData = adminProfile;
    }
  }

  if (!userData) {
    return { status: 'needs-onboarding' };
  }

  if (userData.status === 'SUSPENDED') {
    return { status: 'suspended' };
  }

  try {
    await setDoc(
      doc(firestore, 'users', fbUser.uid),
      {
        lastLoginAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    rethrowIfPermissionDenied(err, OperationType.UPDATE, `users/${fbUser.uid}`);
    throw err;
  }

  await db.users.put(userData);

  let company: Company | null = null;
  if (userData.role === 'SUPER_ADMIN') {
    try {
      const compSnap = await getDocs(collection(firestore, 'companies'));
      for (const cDoc of compSnap.docs) {
        const c = normalizeCloudDates({ id: cDoc.id, ...cDoc.data() }) as Company;
        await db.companies.put(c);
      }
    } catch (err) {
      rethrowIfPermissionDenied(err, OperationType.LIST, 'companies');
      throw err;
    }
  } else if (userData.companyId) {
    let compSnap;
    try {
      compSnap = await getDoc(doc(firestore, 'companies', userData.companyId));
    } catch (err) {
      rethrowIfPermissionDenied(err, OperationType.GET, `companies/${userData.companyId}`);
      throw err;
    }
    if (compSnap.exists()) {
      company = normalizeCloudDates({ id: compSnap.id, ...compSnap.data() }) as Company;
      if (company.status === 'SUSPENDED') {
        return { status: 'suspended-company' };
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

  return { status: 'authenticated', user: userData, company };
}

export async function createCompanyWorkspaceForUser(params: {
  fbUser: FirebaseUser;
  fullName: string;
  phone: string;
  companyName: string;
  recoveryEmail?: string;
}): Promise<{ user: User; company: Company }> {
  const { fbUser, fullName, phone, companyName, recoveryEmail } = params;
  const normalizedPhone = normalizePhone(phone);
  const companyId = crypto.randomUUID();
  const now = new Date();

  const effectiveEmail =
    fbUser.email || formatPhoneToEmail(normalizedPhone);
  const effectiveRecovery =
    recoveryEmail?.trim() ||
    (fbUser.email && !fbUser.email.endsWith('@hullee.app') ? fbUser.email : undefined);

  const companyData: Company = {
    id: companyId,
    name: companyName.trim(),
    email: effectiveRecovery || '',
    phone: normalizedPhone,
    currency: 'ETB',
    taxRate: 0,
    defaultDiscountRate: 0,
    allowedModules: ALL_COMPANY_MODULES,
    ownerUid: fbUser.uid,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  const userData: User = {
    id: fbUser.uid,
    firebaseUid: fbUser.uid,
    companyId,
    fullName: fullName.trim() || fbUser.displayName || 'Workspace Owner',
    phone: normalizedPhone,
    email: effectiveEmail,
    recoveryEmail: effectiveRecovery,
    role: 'COMPANY_ADMIN',
    permissions: ALL_COMPANY_PERMISSIONS,
    status: 'ACTIVE',
    lastLoginAt: now,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  try {
    await setDoc(doc(firestore, 'companies', companyId), {
      ...sanitizeFirestorePayload(companyData),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    rethrowIfPermissionDenied(err, OperationType.CREATE, `companies/${companyId}`);
    throw err;
  }

  try {
    await setDoc(doc(firestore, 'users', fbUser.uid), {
      ...sanitizeFirestorePayload(userData),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    rethrowIfPermissionDenied(err, OperationType.CREATE, `users/${fbUser.uid}`);
    throw err;
  }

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

  return { user: userData, company: companyData };
}
