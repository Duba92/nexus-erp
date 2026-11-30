import fs from 'fs';
import path from 'path';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, updateDoc } from 'firebase/firestore';

const hasEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

describe.runIf(hasEmulator)('Firestore Security Rules (Dirty Dozen & Company Isolation)', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: 'nexus-erp-rules-test',
      firestore: { rules },
    });
  });

  afterAll(async () => {
    if (testEnv) await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'companies', 'comp-a'), { id: 'comp-a', name: 'Company A', email: 'a@test.et', ownerUid: 'admin-a', status: 'ACTIVE' });
      await setDoc(doc(db, 'companies', 'comp-b'), { id: 'comp-b', name: 'Company B', email: 'b@test.et', ownerUid: 'admin-b', status: 'ACTIVE' });

      await setDoc(doc(db, 'users', 'admin-a'), { id: 'admin-a', companyId: 'comp-a', fullName: 'Admin A', email: '251911000001@hullee.app', role: 'COMPANY_ADMIN', status: 'ACTIVE' });
      await setDoc(doc(db, 'users', 'cashier-a'), { id: 'cashier-a', companyId: 'comp-a', fullName: 'Cashier A', email: '251911000002@hullee.app', role: 'CASHIER', status: 'ACTIVE' });
      await setDoc(doc(db, 'users', 'cashier-b'), { id: 'cashier-b', companyId: 'comp-b', fullName: 'Cashier B', email: '251911000003@hullee.app', role: 'CASHIER', status: 'ACTIVE' });
      await setDoc(doc(db, 'admins', 'super-1'), { uid: 'super-1', email: 'dubadida90@gmail.com' });
      await setDoc(doc(db, 'users', 'super-1'), { id: 'super-1', fullName: 'Super Admin', email: 'dubadida90@gmail.com', role: 'SUPER_ADMIN', status: 'ACTIVE' });

      await setDoc(doc(db, 'products', 'prod-b'), { id: 'prod-b', companyId: 'comp-b', name: 'Secret B Product', quantity: 5, costPrice: 10, sellingPrice: 20 });
      await setDoc(doc(db, 'saleItems', 'si-b'), { id: 'si-b', companyId: 'comp-b', saleId: 'sale-b', productId: 'prod-b', quantity: 1, unitPrice: 20, totalPrice: 20 });
      await setDoc(doc(db, 'auditLogs', 'log-a'), { id: 'log-a', companyId: 'comp-a', actorId: 'admin-a', action: 'TEST', entityType: 'SALE', entityId: 's1', summary: 'Log' });
    });
  });

  it('denies unauthenticated access across collections', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'companies', 'comp-a')));
    await assertFails(getDoc(doc(anonDb, 'users', 'admin-a')));
    await assertFails(getDoc(doc(anonDb, 'products', 'prod-b')));
  });

  it('enforces strict company isolation on products and saleItems', async () => {
    const cashierACtx = testEnv.authenticatedContext('cashier-a', { email: '251911000002@hullee.app' }).firestore();
    await assertFails(getDoc(doc(cashierACtx, 'products', 'prod-b')));
    await assertFails(getDoc(doc(cashierACtx, 'saleItems', 'si-b')));
  });

  it('prevents cashier privilege escalation on own user document', async () => {
    const cashierACtx = testEnv.authenticatedContext('cashier-a', { email: '251911000002@hullee.app' }).firestore();
    await assertFails(updateDoc(doc(cashierACtx, 'users', 'cashier-a'), { role: 'SUPER_ADMIN' }));
    await assertFails(updateDoc(doc(cashierACtx, 'users', 'cashier-a'), { companyId: 'comp-b' }));
  });

  it('blocks deletion of immutable audit logs even by company admins and allows Super Admin reads', async () => {
    const adminACtx = testEnv.authenticatedContext('admin-a', { email: '251911000001@hullee.app' }).firestore();
    await assertFails(deleteDoc(doc(adminACtx, 'auditLogs', 'log-a')));

    const superCtx = testEnv.authenticatedContext('super-1', { email: 'dubadida90@gmail.com', email_verified: true }).firestore();
    await assertSucceeds(getDoc(doc(superCtx, 'products', 'prod-b')));
  });
});
