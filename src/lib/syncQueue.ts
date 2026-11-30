import {
  doc,
  setDoc,
  deleteDoc,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { auth, firestore, sanitizeFirestorePayload } from '@/src/lib/firebase';
import { db, type SyncQueueItem } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';

const MAX_ATTEMPTS = 5;

function toFirestoreDates(payload: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    if (value instanceof Date) {
      result[key] = Timestamp.fromDate(value);
    } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
      const parsed = new Date(value);
      result[key] = Number.isNaN(parsed.getTime()) ? value : Timestamp.fromDate(parsed);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export async function refreshSyncCounters(companyId?: string, isSuper = false): Promise<{ pending: number; failed: number }> {
  const all = await db.syncQueue.toArray();
  const scoped = isSuper || !companyId ? all : all.filter((i) => i.companyId === companyId || i.companyId === 'SYSTEM');
  const pending = scoped.filter((i) => i.status === 'PENDING' || i.status === 'SYNCING').length;
  const failed = scoped.filter((i) => i.status === 'FAILED' || i.status === 'CONFLICT').length;

  useAuthStore.getState().setSyncMeta({
    pendingSyncCount: pending,
    failedSyncCount: failed,
    syncStatus: !navigator.onLine ? 'offline' : failed > 0 ? 'error' : pending > 0 ? 'syncing' : 'idle',
  });

  return { pending, failed };
}

export async function enqueueSyncOperation(params: {
  companyId: string;
  collection: string;
  docId: string;
  operation: 'CREATE' | 'UPDATE' | 'DELETE';
  payload?: Record<string, any>;
  idempotencyKey?: string;
}): Promise<string> {
  const now = new Date();
  const key = params.idempotencyKey || `${params.collection}:${params.docId}:${params.operation}:${crypto.randomUUID()}`;

  // Coalesce pending queue items for the same collection + docId
  const existing = await db.syncQueue
    .where('docId')
    .equals(params.docId)
    .and((item) => item.collection === params.collection && (item.status === 'PENDING' || item.status === 'FAILED'))
    .first();

  if (existing && existing.id) {
    if (params.operation === 'DELETE') {
      if (existing.operation === 'CREATE') {
        await db.syncQueue.delete(existing.id);
        await refreshSyncCounters(params.companyId);
        return existing.id;
      }
      await db.syncQueue.update(existing.id, {
        operation: 'DELETE',
        payload: undefined,
        status: 'PENDING',
        attempts: 0,
        lastError: undefined,
        nextRetryAt: undefined,
        updatedAt: now,
      });
      await refreshSyncCounters(params.companyId);
      return existing.id;
    }

    if (params.operation === 'UPDATE') {
      const mergedPayload = sanitizeFirestorePayload({
        ...(existing.payload || {}),
        ...(params.payload || {}),
      });
      await db.syncQueue.update(existing.id, {
        payload: mergedPayload,
        status: 'PENDING',
        attempts: 0,
        lastError: undefined,
        nextRetryAt: undefined,
        updatedAt: now,
      });
      await refreshSyncCounters(params.companyId);
      return existing.id;
    }
  }

  const itemId = crypto.randomUUID();
  const item: SyncQueueItem = {
    id: itemId,
    companyId: params.companyId || 'SYSTEM',
    collection: params.collection,
    docId: params.docId,
    operation: params.operation,
    payload: params.payload ? sanitizeFirestorePayload(params.payload) : undefined,
    status: 'PENDING',
    attempts: 0,
    idempotencyKey: key,
    createdAt: now,
    updatedAt: now,
  };

  await db.syncQueue.add(item);
  await refreshSyncCounters(params.companyId);
  return itemId;
}

async function reconcileOfflinePosSale(item: SyncQueueItem): Promise<void> {
  const payload = item.payload || {};
  const sale = payload.sale as Record<string, any>;
  const saleItems = (payload.saleItems as Record<string, any>[]) || [];
  const movements = (payload.stockMovements as Record<string, any>[]) || [];
  const tx = payload.transaction as Record<string, any> | undefined;

  if (!sale || !sale.id) {
    throw new Error('Malformed offline sale sync payload');
  }

  await runTransaction(firestore, async (fsTx) => {
    const saleRef = doc(firestore, 'sales', sale.id);
    const existingSaleSnap = await fsTx.get(saleRef);
    if (existingSaleSnap.exists()) {
      // Idempotent guard: sale was already reconciled on cloud
      return;
    }

    const productUpdates: { ref: ReturnType<typeof doc>; newQty: number }[] = [];

    for (const line of saleItems) {
      const prodRef = doc(firestore, 'products', line.productId);
      const prodSnap = await fsTx.get(prodRef);
      if (!prodSnap.exists()) {
        throw new Error(`Product ${line.productName || line.productId} no longer exists in cloud inventory.`);
      }
      const currentQty = Number(prodSnap.data().quantity ?? 0);
      if (currentQty < Number(line.quantity)) {
        throw new Error(
          `Stock conflict for ${prodSnap.data().name || line.productId}: cloud has ${currentQty}, offline sale requested ${line.quantity}.`
        );
      }
      productUpdates.push({
        ref: prodRef,
        newQty: currentQty - Number(line.quantity),
      });
    }

    for (const upd of productUpdates) {
      fsTx.update(upd.ref, {
        quantity: upd.newQty,
        updatedAt: serverTimestamp(),
      });
    }

    fsTx.set(saleRef, {
      ...toFirestoreDates(sanitizeFirestorePayload(sale)),
      paymentStatus: 'PAID',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const line of saleItems) {
      fsTx.set(doc(firestore, 'saleItems', line.id), {
        ...toFirestoreDates(sanitizeFirestorePayload(line)),
        createdAt: serverTimestamp(),
      });
    }

    for (const mv of movements) {
      fsTx.set(doc(firestore, 'stockMovements', mv.id), {
        ...toFirestoreDates(sanitizeFirestorePayload(mv)),
        createdAt: serverTimestamp(),
      });
    }

    if (tx && tx.id) {
      fsTx.set(doc(firestore, 'transactions', tx.id), {
        ...toFirestoreDates(sanitizeFirestorePayload(tx)),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  });

  // Confirm sale status locally after Firestore transaction succeeds
  await db.sales.update(sale.id, {
    paymentStatus: 'PAID',
    updatedAt: new Date(),
  });
}

let isFlushing = false;

export async function flushSyncQueue(companyId?: string, isSuper = false): Promise<{ synced: number; failed: number }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    await refreshSyncCounters(companyId, isSuper);
    return { synced: 0, failed: 0 };
  }
  if (!auth.currentUser || auth.currentUser.isAnonymous) {
    return { synced: 0, failed: 0 };
  }
  if (isFlushing) {
    return { synced: 0, failed: 0 };
  }

  isFlushing = true;
  useAuthStore.getState().setSyncMeta({ syncStatus: 'syncing' });

  let syncedCount = 0;
  let failedCount = 0;

  try {
    const now = new Date();
    const queue = await db.syncQueue.orderBy('createdAt').toArray();
    const eligible = queue.filter((item) => {
      if (!isSuper && companyId && item.companyId !== companyId && item.companyId !== 'SYSTEM') {
        return false;
      }
      if (item.status === 'CONFLICT') return false;
      if (item.status === 'FAILED' && item.attempts >= MAX_ATTEMPTS) return false;
      if (item.nextRetryAt && new Date(item.nextRetryAt) > now) return false;
      return true;
    });

    for (const item of eligible) {
      if (!item.id) continue;
      try {
        await db.syncQueue.update(item.id, { status: 'SYNCING', updatedAt: new Date() });

        if (item.collection === '__pos_sale_bundle__') {
          await reconcileOfflinePosSale(item);
        } else if (item.operation === 'DELETE') {
          await deleteDoc(doc(firestore, item.collection, item.docId));
        } else if (item.operation === 'CREATE') {
          const clean = toFirestoreDates(sanitizeFirestorePayload(item.payload || {}));
          await setDoc(doc(firestore, item.collection, item.docId), {
            ...clean,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (item.operation === 'UPDATE') {
          const clean = toFirestoreDates(sanitizeFirestorePayload(item.payload || {}));
          delete clean.createdAt;
          await setDoc(
            doc(firestore, item.collection, item.docId),
            {
              ...clean,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }

        await db.syncQueue.delete(item.id);
        syncedCount += 1;
      } catch (err: any) {
        const message = err instanceof Error ? err.message : String(err);
        const isConflict = message.includes('Stock conflict') || message.includes('no longer exists');
        const nextAttempts = (item.attempts || 0) + 1;
        const backoffMs = Math.min(60000, Math.pow(2, nextAttempts) * 1500);

        await db.syncQueue.update(item.id, {
          status: isConflict ? 'CONFLICT' : 'FAILED',
          attempts: nextAttempts,
          lastError: message,
          nextRetryAt: isConflict ? undefined : new Date(Date.now() + backoffMs),
          updatedAt: new Date(),
        });

        if (isConflict && companyId) {
          await db.notifications.put({
            id: `sync-conflict-${item.docId}`,
            companyId: item.companyId,
            type: 'SYNC_FAILED',
            severity: 'critical',
            title: 'Offline Sync Conflict Detected',
            message,
            entityType: item.collection,
            entityId: item.docId,
            read: false,
            createdAt: new Date(),
          });
        }

        failedCount += 1;
        useAuthStore.getState().setSyncMeta({ lastSyncError: message });
      }
    }

    if (syncedCount > 0) {
      useAuthStore.getState().setSyncMeta({
        lastSyncedAt: new Date().toISOString(),
        lastSyncError: failedCount > 0 ? useAuthStore.getState().lastSyncError : null,
      });
    }
  } finally {
    isFlushing = false;
    await refreshSyncCounters(companyId, isSuper);
  }

  return { synced: syncedCount, failed: failedCount };
}

export async function retryFailedSyncItems(companyId?: string, isSuper = false): Promise<{ synced: number; failed: number }> {
  const items = await db.syncQueue.toArray();
  for (const item of items) {
    if (!item.id) continue;
    if (!isSuper && companyId && item.companyId !== companyId && item.companyId !== 'SYSTEM') continue;
    if (item.status === 'FAILED') {
      await db.syncQueue.update(item.id, {
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: undefined,
        updatedAt: new Date(),
      });
    }
  }
  return flushSyncQueue(companyId, isSuper);
}

export async function syncWrite(params: {
  companyId: string;
  collection: string;
  docId: string;
  operation: 'CREATE' | 'UPDATE' | 'DELETE';
  payload?: Record<string, any>;
}): Promise<'synced' | 'queued'> {
  if (typeof navigator !== 'undefined' && navigator.onLine && auth.currentUser && !auth.currentUser.isAnonymous) {
    try {
      if (params.operation === 'DELETE') {
        await deleteDoc(doc(firestore, params.collection, params.docId));
      } else if (params.operation === 'CREATE') {
        const clean = toFirestoreDates(sanitizeFirestorePayload(params.payload || {}));
        await setDoc(doc(firestore, params.collection, params.docId), {
          ...clean,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const clean = toFirestoreDates(sanitizeFirestorePayload(params.payload || {}));
        delete clean.createdAt;
        await setDoc(
          doc(firestore, params.collection, params.docId),
          {
            ...clean,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      useAuthStore.getState().setSyncMeta({ lastSyncedAt: new Date().toISOString() });
      return 'synced';
    } catch (err) {
      console.warn(`Cloud write deferred to sync queue for ${params.collection}/${params.docId}:`, err);
    }
  }

  await enqueueSyncOperation(params);
  return 'queued';
}
