import { useEffect } from 'react';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, firestore, handleFirestoreError, OperationType } from '@/src/lib/firebase';
import { db } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { flushSyncQueue, refreshSyncCounters } from '@/src/lib/syncQueue';
import { toast } from 'sonner';

function normalizeDocDates(docData: Record<string, any>): Record<string, any> {
  const putData: Record<string, any> = { ...docData };
  delete putData.passwordHash;
  delete putData.password;
  delete putData.secret;

  const dateFields = ['createdAt', 'updatedAt', 'date', 'dueDate', 'checkIn', 'checkOut', 'voidedAt', 'paidAt', 'periodStart', 'periodEnd', 'lastLoginAt'];
  for (const field of dateFields) {
    const val = putData[field];
    if (!val) continue;
    if (typeof val?.toDate === 'function') {
      putData[field] = val.toDate();
    } else if (typeof val?.seconds === 'number') {
      putData[field] = new Date(val.seconds * 1000);
    } else if (typeof val === 'string') {
      const parsed = new Date(val);
      if (!Number.isNaN(parsed.getTime())) putData[field] = parsed;
    }
  }

  if (!putData.createdAt) {
    putData.createdAt = new Date();
  }

  Object.keys(putData).forEach((key) => {
    if (putData[key] === undefined) {
      delete putData[key];
    }
  });

  return putData;
}

async function generateAutomatedAlerts(companyId: string) {
  try {
    const products = await db.products.where('companyId').equals(companyId).toArray();
    for (const p of products) {
      if (p.quantity <= p.lowStockThreshold) {
        await db.notifications.put({
          id: `low-stock-${p.id}`,
          companyId,
          type: 'LOW_STOCK',
          severity: p.quantity <= 0 ? 'critical' : 'warning',
          title: p.quantity <= 0 ? `Out of stock: ${p.name}` : `Low stock: ${p.name}`,
          message: `${p.name} has ${p.quantity} ${p.unit} remaining (threshold ${p.lowStockThreshold}).`,
          entityType: 'PRODUCT',
          entityId: p.id,
          read: false,
          createdAt: new Date(),
        });
      }
    }

    const now = new Date();
    const loans = await db.loans.where('companyId').equals(companyId).toArray();
    for (const loan of loans) {
      if (loan.status !== 'PAID' && loan.dueDate && new Date(loan.dueDate) < now) {
        await db.notifications.put({
          id: `overdue-loan-${loan.id}`,
          companyId,
          type: 'OVERDUE_LOAN',
          severity: 'warning',
          title: `Overdue loan: ${loan.borrowerName}`,
          message: `ETB ${loan.remainingAmount.toFixed(2)} overdue since ${new Date(loan.dueDate).toLocaleDateString()}.`,
          entityType: 'LOAN',
          entityId: loan.id,
          read: false,
          createdAt: new Date(),
        });
      }
    }
  } catch (err) {
    console.warn('Alert generation warning:', err);
  }
}

export function useSync() {
  const { currentCompany, currentUser, isAuthenticated, updateUser, updateCompany, logout, setSyncMeta } =
    useAuthStore();

  // Monitor Firebase Auth session state & enforce account status
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (fbUser) => {
      if (!isAuthenticated) return;

      if (!fbUser || fbUser.isAnonymous) {
        // If browser is online and Firebase Auth has no valid session, force re-login
        if (navigator.onLine) {
          await logout();
        }
        return;
      }

      if (navigator.onLine) {
        try {
          if (fbUser.email === 'dubadida90@gmail.com' && fbUser.emailVerified) {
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

          const userSnap = await getDoc(doc(firestore, 'users', fbUser.uid));
          if (userSnap.exists()) {
            const cloudUser = normalizeDocDates({ id: userSnap.id, ...userSnap.data() }) as any;
            if (cloudUser.status === 'SUSPENDED') {
              toast.error('Your account has been suspended by an administrator.');
              await logout();
              return;
            }
            await db.users.put(cloudUser);
            updateUser(cloudUser);
          }
        } catch (err) {
          console.warn('Auth session verification check warning:', err);
        }
      }
    });

    return () => unsubAuth();
  }, [isAuthenticated]);

  useEffect(() => {
    if (!currentUser || !isAuthenticated) return;

    const isSuper = currentUser.role === 'SUPER_ADMIN';
    const isManagerOrAdmin =
      currentUser.role === 'SUPER_ADMIN' ||
      currentUser.role === 'COMPANY_ADMIN' ||
      currentUser.role === 'MANAGER';
    const companyId = currentCompany?.id;

    void refreshSyncCounters(companyId, isSuper);
    if (navigator.onLine) {
      void flushSyncQueue(companyId, isSuper);
    }

    if (companyId) {
      void generateAutomatedAlerts(companyId);
    }

    const unsubscribers: (() => void)[] = [];

    const applySnapshotChanges = async (collName: string, snapshot: any) => {
      const localTable = (db as any)[collName];
      if (!localTable) return;

      for (const change of snapshot.docChanges()) {
        const docId = change.doc.id;
        // Never overwrite an item that currently has unsynced local changes queued
        const pendingOp = await db.syncQueue
          .where('docId')
          .equals(docId)
          .and((q) => q.collection === collName || q.collection === '__pos_sale_bundle__')
          .first();
        if (pendingOp) continue;

        if (change.type === 'removed') {
          await localTable.delete(docId);
        } else {
          const putData = normalizeDocDates({ id: docId, ...change.doc.data() });
          await localTable.put(putData);

          if (collName === 'companies' && docId === companyId) {
            updateCompany(putData as any);
          }
          if (collName === 'users' && docId === currentUser.id) {
            if (putData.status === 'SUSPENDED') {
              toast.error('Account suspended.');
              await logout();
              return;
            }
            updateUser(putData as any);
          }
        }
      }
    };

    if (auth.currentUser && !auth.currentUser.isAnonymous) {
      if (isSuper) {
        const globalCollections = ['companies', 'users', 'auditLogs'];
        globalCollections.forEach((collName) => {
          const q = collection(firestore, collName);
          const unsub = onSnapshot(
            q,
            (snap) => {
              void applySnapshotChanges(collName, snap);
            },
            (error) => {
              console.warn(`Super Admin listener error on ${collName}:`, error.message);
            }
          );
          unsubscribers.push(unsub);
        });
      }

      if (companyId) {
        // Subscribe to own company document
        const compUnsub = onSnapshot(
          doc(firestore, 'companies', companyId),
          (snap) => {
            if (snap.exists()) {
              const data = normalizeDocDates({ id: snap.id, ...snap.data() }) as any;
              void db.companies.put(data);
              updateCompany(data);
            }
          },
          (error) => {
            console.warn('Company listener warning:', error.message);
          }
        );
        unsubscribers.push(compUnsub);

        // Role-scoped user synchronization (Cashiers/Employees only read own user doc)
        if (isManagerOrAdmin && !isSuper) {
          const usersQ = query(collection(firestore, 'users'), where('companyId', '==', companyId));
          unsubscribers.push(
            onSnapshot(
              usersQ,
              (snap) => void applySnapshotChanges('users', snap),
              (error) => console.warn('Users sync error:', error.message)
            )
          );
        } else if (!isSuper && currentUser.id) {
          unsubscribers.push(
            onSnapshot(
              doc(firestore, 'users', currentUser.id),
              (snap) => {
                if (snap.exists()) {
                  const data = normalizeDocDates({ id: snap.id, ...snap.data() }) as any;
                  void db.users.put(data);
                  updateUser(data);
                }
              },
              (error) => console.warn('Self user sync error:', error.message)
            )
          );
        }

        const companyCollections = [
          'departments',
          'products',
          'stockMovements',
          'categories',
          'suppliers',
          'sales',
          'saleItems',
          'transactions',
          'notifications',
        ];

        if (isManagerOrAdmin || currentUser.permissions?.includes('inventory')) {
          companyCollections.push('purchases', 'purchaseItems');
        }
        if (isManagerOrAdmin) {
          companyCollections.push(
            'supplierPayments',
            'loans',
            'loanRepayments',
            'attendance',
            'accounts',
            'journalEntries',
            'payrollRuns',
            'payslips',
            'auditLogs'
          );
        } else if (currentUser.permissions?.includes('loans')) {
          companyCollections.push('loans', 'loanRepayments');
        }

        for (const collName of companyCollections) {
          const q = query(collection(firestore, collName), where('companyId', '==', companyId));
          const unsub = onSnapshot(
            q,
            (snap) => {
              void applySnapshotChanges(collName, snap);
            },
            (error) => {
              try {
                handleFirestoreError(error, OperationType.LIST, collName);
              } catch {
                // Logged cleanly without crashing active offline-first UI
              }
            }
          );
          unsubscribers.push(unsub);
        }
      }
    }

    const handleOnline = async () => {
      setSyncMeta({ syncStatus: 'syncing' });
      const res = await flushSyncQueue(companyId, isSuper);
      if (res.synced > 0) {
        toast.success(`Synced ${res.synced} queued change${res.synced === 1 ? '' : 's'} to cloud.`);
      }
      if (res.failed > 0) {
        toast.error(`${res.failed} queued operation(s) require attention in Sync Center.`);
      }
    };

    const handleOffline = () => {
      setSyncMeta({ syncStatus: 'offline' });
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      unsubscribers.forEach((u) => u());
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [currentCompany?.id, currentUser?.id, currentUser?.role, isAuthenticated]);
}
