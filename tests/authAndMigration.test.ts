import { describe, it, expect } from 'vitest';
import Dexie from 'dexie';
import {
  normalizePhone,
  resolveLoginIdentifier,
  sanitizeFirestorePayload,
  getFriendlyAuthError,
} from '@/src/lib/firebase';
import { db } from '@/src/lib/db';

describe('Authentication & Secret Hygiene', () => {
  it('normalizes Ethiopian phone formats into canonical 251 digits', () => {
    expect(normalizePhone('0911223344')).toBe('251911223344');
    expect(normalizePhone('911223344')).toBe('251911223344');
    expect(normalizePhone('+251 911 223 344')).toBe('251911223344');
    expect(normalizePhone('0712345678')).toBe('251712345678');
  });

  it('resolves phone and direct email login identifiers accurately', () => {
    const phoneId = resolveLoginIdentifier('0911223344');
    expect(phoneId.isDirectEmail).toBe(false);
    expect(phoneId.normalizedPhone).toBe('251911223344');
    expect(phoneId.email).toBe('251911223344@hullee.app');

    const emailId = resolveLoginIdentifier('Dubadida90@Gmail.com ');
    expect(emailId.isDirectEmail).toBe(true);
    expect(emailId.email).toBe('dubadida90@gmail.com');
  });

  it('strips passwordHash, password, secret, null, and undefined from Firestore payloads', () => {
    const cleaned = sanitizeFirestorePayload({
      id: 'u1',
      fullName: 'Abebe',
      passwordHash: 'plaintext123',
      password: 'secret',
      secret: 'topsecret',
      optionalField: undefined,
      nullField: null,
      nested: [{ passwordHash: 'bad', ok: true }],
    });

    expect(cleaned).not.toHaveProperty('passwordHash');
    expect(cleaned).not.toHaveProperty('password');
    expect(cleaned).not.toHaveProperty('secret');
    expect(cleaned).not.toHaveProperty('optionalField');
    expect(cleaned).not.toHaveProperty('nullField');
    expect(cleaned.nested[0]).toEqual({ ok: true });
  });

  it('upgrades legacy v1 IndexedDB removing passwordHash & hardcoded super-admin-1 and backfilling saleItems companyId', async () => {
    const tempName = `TestMigrationDB_${Date.now()}`;
    const v1 = new Dexie(tempName);
    v1.version(1).stores({
      companies: 'id, name, email',
      users: 'id, companyId, phone, role',
      sales: 'id, companyId, userId, date',
      saleItems: 'id, saleId, productId, companyId',
      purchases: 'id, companyId, supplierId, date',
      purchaseItems: 'id, purchaseId, productId, companyId',
    });
    await v1.open();
    await v1.table('users').put({
      id: 'super-admin-1',
      fullName: 'Legacy Hardcoded',
      email: 'admin@hullee.com',
      phone: '251992932031',
      role: 'SUPER_ADMIN',
      passwordHash: '341256',
    });
    await v1.table('users').put({
      id: 'user-real-1',
      companyId: 'comp-1',
      fullName: 'Real User',
      email: '251911000001@hullee.app',
      phone: '251911000001',
      role: 'CASHIER',
      passwordHash: 'legacy_pw',
    });
    await v1.table('sales').put({ id: 'sale-1', companyId: 'comp-1', userId: 'user-real-1', date: new Date(), total: 100 });
    await v1.table('saleItems').put({ id: 'si-1', saleId: 'sale-1', productId: 'p-1', quantity: 1, unitPrice: 100, totalPrice: 100 });
    v1.close();

    // Open with v2 schema + upgrade hook mirroring HulleeDatabase
    const v2 = new Dexie(tempName);
    v2.version(1).stores({
      companies: 'id, name, email',
      users: 'id, companyId, phone, role',
      sales: 'id, companyId, userId, date',
      saleItems: 'id, saleId, productId, companyId',
      purchases: 'id, companyId, supplierId, date',
      purchaseItems: 'id, purchaseId, productId, companyId',
    });
    v2.version(2)
      .stores({
        companies: 'id, name, email, status',
        users: 'id, companyId, phone, email, role, status',
        sales: 'id, companyId, userId, date',
        saleItems: 'id, companyId, saleId, productId',
        purchases: 'id, companyId, supplierId, date',
        purchaseItems: 'id, companyId, purchaseId, productId',
      })
      .upgrade(async (tx) => {
        await tx.table('users').toCollection().modify((u: any) => {
          delete u.passwordHash;
          if (!u.status) u.status = 'ACTIVE';
        });
        const legacy = await tx.table('users').get('super-admin-1');
        if (legacy && legacy.email === 'admin@hullee.com') {
          await tx.table('users').delete('super-admin-1');
        }
        const sales = await tx.table('sales').toArray();
        const map = new Map<string, string>(sales.map((s: any) => [s.id, s.companyId]));
        await tx.table('saleItems').toCollection().modify((item: any) => {
          if (!item.companyId && map.has(item.saleId)) item.companyId = map.get(item.saleId);
        });
      });

    await v2.open();
    expect(await v2.table('users').get('super-admin-1')).toBeUndefined();
    const migratedUser = await v2.table('users').get('user-real-1');
    expect(migratedUser).toBeDefined();
    expect(migratedUser.passwordHash).toBeUndefined();
    expect(migratedUser.status).toBe('ACTIVE');

    const migratedItem = await v2.table('saleItems').get('si-1');
    expect(migratedItem.companyId).toBe('comp-1');
    v2.close();
    await Dexie.delete(tempName);
    expect(db.name).toBe('HulleePOS_DB_v4');
  });

  it('maps auth/operation-not-allowed and other Firebase Auth codes into actionable guidance', () => {
    const regMsg = getFriendlyAuthError({ code: 'auth/operation-not-allowed', message: 'Firebase: Error (auth/operation-not-allowed).' }, 'register');
    expect(regMsg).toContain('Continue with Google');
    expect(regMsg).toContain('Email/Password');

    const provMsg = getFriendlyAuthError({ code: 'auth/operation-not-allowed' }, 'provision');
    expect(provMsg).toContain('Firebase Console');
    expect(provMsg).toContain('Sign-in method');

    expect(getFriendlyAuthError({ code: 'auth/email-already-in-use' }, 'register')).toContain('already registered');
    expect(getFriendlyAuthError({ code: 'auth/popup-blocked' }, 'login')).toContain('blocked');
    expect(getFriendlyAuthError({ code: 'auth/unauthorized-domain' }, 'login')).toContain('Authorized domains');
    expect(getFriendlyAuthError(new Error('{"error":"Missing or insufficient permissions"}'), 'login')).toBe('Missing or insufficient permissions');
  });
});
