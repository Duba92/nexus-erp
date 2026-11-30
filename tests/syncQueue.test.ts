import { describe, it, expect } from 'vitest';
import { db } from '@/src/lib/db';
import { enqueueSyncOperation, refreshSyncCounters } from '@/src/lib/syncQueue';

describe('Offline Sync Queue Coalescing & Company Isolation', () => {
  it('coalesces CREATE + UPDATE into a single CREATE operation', async () => {
    await enqueueSyncOperation({
      companyId: 'comp-a',
      collection: 'products',
      docId: 'prod-1',
      operation: 'CREATE',
      payload: { id: 'prod-1', companyId: 'comp-a', name: 'Coffee', sellingPrice: 120 },
    });

    await enqueueSyncOperation({
      companyId: 'comp-a',
      collection: 'products',
      docId: 'prod-1',
      operation: 'UPDATE',
      payload: { sellingPrice: 150 },
    });

    const items = await db.syncQueue.toArray();
    expect(items).toHaveLength(1);
    expect(items[0].operation).toBe('CREATE');
    expect(items[0].payload?.name).toBe('Coffee');
    expect(items[0].payload?.sellingPrice).toBe(150);
  });

  it('cancels queued CREATE when deleted locally before ever syncing', async () => {
    await enqueueSyncOperation({
      companyId: 'comp-a',
      collection: 'products',
      docId: 'prod-temp',
      operation: 'CREATE',
      payload: { id: 'prod-temp', companyId: 'comp-a', name: 'Temp' },
    });

    await enqueueSyncOperation({
      companyId: 'comp-a',
      collection: 'products',
      docId: 'prod-temp',
      operation: 'DELETE',
    });

    const items = await db.syncQueue.toArray();
    expect(items).toHaveLength(0);
  });

  it('counts pending sync items strictly scoped per company', async () => {
    await enqueueSyncOperation({
      companyId: 'comp-a',
      collection: 'products',
      docId: 'p1',
      operation: 'CREATE',
      payload: { id: 'p1', companyId: 'comp-a' },
    });
    await enqueueSyncOperation({
      companyId: 'comp-b',
      collection: 'products',
      docId: 'p2',
      operation: 'CREATE',
      payload: { id: 'p2', companyId: 'comp-b' },
    });

    const compACounters = await refreshSyncCounters('comp-a', false);
    expect(compACounters.pending).toBe(1);

    const superCounters = await refreshSyncCounters(undefined, true);
    expect(superCounters.pending).toBe(2);
  });
});
