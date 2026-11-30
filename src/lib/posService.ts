import { doc, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';
import { auth, firestore, sanitizeFirestorePayload } from '@/src/lib/firebase';
import {
  db,
  roundEtb,
  type Company,
  type Product,
  type Sale,
  type SaleItem,
  type StockMovement,
  type Transaction,
  type User,
} from '@/src/lib/db';
import { enqueueSyncOperation, syncWrite } from '@/src/lib/syncQueue';
import { ensureDefaultAccounts, postJournalEntry } from '@/src/lib/accounting';
import { recordAuditLog } from '@/src/lib/audit';

export interface PosCartItem extends Product {
  cartQuantity: number;
}

export interface CartTotals {
  subtotal: number;
  discount: number;
  taxableAmount: number;
  tax: number;
  total: number;
}

export function calculateCartTotals(
  items: Array<{ sellingPrice: number; cartQuantity: number }>,
  taxRatePercent = 0,
  discountAmount = 0
): CartTotals {
  const subtotal = roundEtb(
    items.reduce((acc, item) => acc + Math.max(0, item.sellingPrice) * Math.max(0, item.cartQuantity), 0)
  );
  const clampedDiscount = roundEtb(Math.min(subtotal, Math.max(0, discountAmount)));
  const taxableAmount = roundEtb(Math.max(0, subtotal - clampedDiscount));
  const safeTaxRate = Math.max(0, Math.min(100, taxRatePercent));
  const tax = roundEtb((taxableAmount * safeTaxRate) / 100);
  const total = roundEtb(taxableAmount + tax);

  return {
    subtotal,
    discount: clampedDiscount,
    taxableAmount,
    tax,
    total,
  };
}

export interface ExecuteSaleResult {
  sale: Sale;
  saleItems: SaleItem[];
  mode: 'online-confirmed' | 'offline-pending';
}

export async function executeAtomicSale(params: {
  company: Company;
  user: User;
  cart: PosCartItem[];
  paymentMethod: 'CASH' | 'BANK' | 'MOBILE';
  discountAmount?: number;
  customerName?: string;
  idempotencyKey?: string;
}): Promise<ExecuteSaleResult> {
  const { company, user, cart, paymentMethod } = params;
  if (!company.id || !user.id) {
    throw new Error('Company and user context are required to complete a sale.');
  }
  if (!cart.length) {
    throw new Error('Cart cannot be empty.');
  }

  for (const item of cart) {
    if (!item.id || item.cartQuantity <= 0 || !Number.isFinite(item.cartQuantity)) {
      throw new Error(`Invalid quantity for ${item.name}`);
    }
    if (item.sellingPrice < 0 || !Number.isFinite(item.sellingPrice)) {
      throw new Error(`Invalid price for ${item.name}`);
    }
  }

  const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
  const duplicateSale = await db.sales.where('idempotencyKey').equals(idempotencyKey).first();
  if (duplicateSale) {
    const existingItems = await db.saleItems.where('saleId').equals(duplicateSale.id!).toArray();
    return {
      sale: duplicateSale,
      saleItems: existingItems,
      mode: duplicateSale.paymentStatus === 'PENDING_SYNC' ? 'offline-pending' : 'online-confirmed',
    };
  }

  const taxRate = company.taxRate ?? 0;
  const totals = calculateCartTotals(cart, taxRate, params.discountAmount ?? 0);
  const saleId = crypto.randomUUID();
  const now = new Date();
  const receiptNumber = `RCP-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${saleId.slice(0, 6).toUpperCase()}`;

  const isOnline = typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser) && !auth.currentUser?.isAnonymous;

  const saleItems: SaleItem[] = cart.map((item) => ({
    id: crypto.randomUUID(),
    companyId: company.id!,
    saleId,
    productId: item.id!,
    productName: item.name,
    quantity: item.cartQuantity,
    unitPrice: roundEtb(item.sellingPrice),
    costPrice: roundEtb(item.costPrice),
    totalPrice: roundEtb(item.sellingPrice * item.cartQuantity),
    createdAt: now,
  }));

  const txRecord: Transaction = {
    id: crypto.randomUUID(),
    companyId: company.id!,
    type: 'INCOME',
    category: 'Sales Revenue',
    amount: totals.total,
    description: `POS Sale ${receiptNumber}`,
    date: now,
    approvalStatus: 'APPROVED',
    paymentMethod,
    referenceId: saleId,
    referenceType: 'SALE',
    createdBy: user.id!,
    createdAt: now,
  };

  let finalMovements: StockMovement[] = [];
  let mode: ExecuteSaleResult['mode'] = 'offline-pending';

  const saleRecord: Sale = {
    id: saleId,
    companyId: company.id!,
    userId: user.id!,
    cashierName: user.fullName,
    receiptNumber,
    date: now,
    subtotal: totals.subtotal,
    tax: totals.tax,
    taxRate,
    discount: totals.discount,
    total: totals.total,
    paymentMethod,
    paymentStatus: isOnline ? 'PAID' : 'PENDING_SYNC',
    customerName: params.customerName?.trim() || undefined,
    idempotencyKey,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  if (isOnline) {
    // Authoritative cloud Firestore transaction FIRST to guarantee no concurrent overselling
    await runTransaction(firestore, async (fsTx) => {
      const stockChecks: Array<{
        item: PosCartItem;
        ref: ReturnType<typeof doc>;
        previousQty: number;
        newQty: number;
      }> = [];

      for (const item of cart) {
        const prodRef = doc(firestore, 'products', item.id!);
        const prodSnap = await fsTx.get(prodRef);
        if (!prodSnap.exists()) {
          throw new Error(`Product "${item.name}" was removed or does not exist.`);
        }
        const serverQty = Number(prodSnap.data().quantity ?? 0);
        if (serverQty < item.cartQuantity) {
          throw new Error(
            `Insufficient stock for "${item.name}". Available: ${serverQty}, requested: ${item.cartQuantity}.`
          );
        }
        stockChecks.push({
          item,
          ref: prodRef,
          previousQty: serverQty,
          newQty: serverQty - item.cartQuantity,
        });
      }

      const movements: StockMovement[] = [];
      for (const check of stockChecks) {
        fsTx.update(check.ref, {
          quantity: check.newQty,
          updatedAt: serverTimestamp(),
        });
        const mv: StockMovement = {
          id: crypto.randomUUID(),
          companyId: company.id!,
          productId: check.item.id!,
          productName: check.item.name,
          type: 'SALE',
          quantityDelta: -check.item.cartQuantity,
          previousQty: check.previousQty,
          newQty: check.newQty,
          referenceId: saleId,
          referenceType: 'SALE',
          actorId: user.id!,
          actorName: user.fullName,
          reason: `POS Sale ${receiptNumber}`,
          createdAt: now,
        };
        movements.push(mv);
        fsTx.set(doc(firestore, 'stockMovements', mv.id!), {
          ...sanitizeFirestorePayload(mv),
          createdAt: serverTimestamp(),
        });
      }

      fsTx.set(doc(firestore, 'sales', saleId), {
        ...sanitizeFirestorePayload(saleRecord),
        date: Timestamp.fromDate(now),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      for (const line of saleItems) {
        fsTx.set(doc(firestore, 'saleItems', line.id!), {
          ...sanitizeFirestorePayload(line),
          createdAt: serverTimestamp(),
        });
      }

      fsTx.set(doc(firestore, 'transactions', txRecord.id!), {
        ...sanitizeFirestorePayload(txRecord),
        date: Timestamp.fromDate(now),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      finalMovements = movements;
    });

    mode = 'online-confirmed';
  }

  // Persist locally in Dexie atomically
  await db.transaction(
    'rw',
    [db.sales, db.saleItems, db.products, db.stockMovements, db.transactions],
    async () => {
      if (!isOnline) {
        const movements: StockMovement[] = [];
        for (const item of cart) {
          const localProd = await db.products.get(item.id!);
          const prevQty = Number(localProd?.quantity ?? item.quantity);
          if (prevQty < item.cartQuantity) {
            throw new Error(`Insufficient local stock for "${item.name}". Available: ${prevQty}.`);
          }
          const newQty = prevQty - item.cartQuantity;
          await db.products.update(item.id!, {
            quantity: newQty,
            updatedAt: now,
          });
          movements.push({
            id: crypto.randomUUID(),
            companyId: company.id!,
            productId: item.id!,
            productName: item.name,
            type: 'SALE',
            quantityDelta: -item.cartQuantity,
            previousQty: prevQty,
            newQty,
            referenceId: saleId,
            referenceType: 'SALE',
            actorId: user.id!,
            actorName: user.fullName,
            reason: `Offline POS Sale ${receiptNumber}`,
            createdAt: now,
          });
        }
        finalMovements = movements;
      } else {
        for (const mv of finalMovements) {
          await db.products.update(mv.productId, {
            quantity: mv.newQty,
            updatedAt: now,
          });
        }
      }

      await db.sales.add(saleRecord);
      await db.saleItems.bulkAdd(saleItems);
      await db.stockMovements.bulkAdd(finalMovements);
      await db.transactions.add(txRecord);
    }
  );

  if (!isOnline) {
    await enqueueSyncOperation({
      companyId: company.id!,
      collection: '__pos_sale_bundle__',
      docId: saleId,
      operation: 'CREATE',
      idempotencyKey,
      payload: {
        sale: saleRecord,
        saleItems,
        stockMovements: finalMovements,
        transaction: txRecord,
      },
    });
  }

  // Post double-entry accounting journal entry
  try {
    const accounts = await ensureDefaultAccounts(company.id!);
    const cashAcc = accounts.find((a) => a.code === (paymentMethod === 'CASH' ? '1000' : '1010'));
    const revAcc = accounts.find((a) => a.code === '4000');
    const taxAcc = accounts.find((a) => a.code === '2100');
    const cogsAcc = accounts.find((a) => a.code === '5000');
    const invAcc = accounts.find((a) => a.code === '1200');

    const totalCost = roundEtb(
      saleItems.reduce((sum, l) => sum + (l.costPrice || 0) * l.quantity, 0)
    );

    if (cashAcc && revAcc) {
      const lines = [
        {
          accountId: cashAcc.id!,
          accountCode: cashAcc.code,
          accountName: cashAcc.name,
          debit: totals.total,
          credit: 0,
        },
        {
          accountId: revAcc.id!,
          accountCode: revAcc.code,
          accountName: revAcc.name,
          debit: 0,
          credit: roundEtb(totals.total - totals.tax),
        },
      ];

      if (totals.tax > 0 && taxAcc) {
        lines.push({
          accountId: taxAcc.id!,
          accountCode: taxAcc.code,
          accountName: taxAcc.name,
          debit: 0,
          credit: totals.tax,
        });
      }

      if (totalCost > 0 && cogsAcc && invAcc) {
        lines.push(
          {
            accountId: cogsAcc.id!,
            accountCode: cogsAcc.code,
            accountName: cogsAcc.name,
            debit: totalCost,
            credit: 0,
          },
          {
            accountId: invAcc.id!,
            accountCode: invAcc.code,
            accountName: invAcc.name,
            debit: 0,
            credit: totalCost,
          }
        );
      }

      await postJournalEntry({
        companyId: company.id!,
        description: `POS Sale ${receiptNumber} (${paymentMethod})`,
        date: now,
        referenceId: saleId,
        referenceType: 'SALE',
        lines,
        actorId: user.id!,
      });
    }
  } catch (accErr) {
    console.warn('Accounting entry post warning:', accErr);
  }

  await recordAuditLog({
    companyId: company.id!,
    actor: user,
    action: 'SALE_COMPLETED',
    entityType: 'SALE',
    entityId: saleId,
    summary: `Completed POS sale ${receiptNumber} for ETB ${totals.total.toFixed(2)} (${mode})`,
  });

  return {
    sale: saleRecord,
    saleItems,
    mode,
  };
}

export async function voidOrReverseSale(params: {
  saleId: string;
  reason: string;
  actor: User;
}): Promise<void> {
  const { saleId, reason, actor } = params;
  const sale = await db.sales.get(saleId);
  if (!sale) throw new Error('Sale record not found');
  if (sale.paymentStatus === 'VOIDED') {
    throw new Error('Sale has already been voided.');
  }

  const items = await db.saleItems.where('saleId').equals(saleId).toArray();
  const now = new Date();
  const reversalTx: Transaction = {
    id: crypto.randomUUID(),
    companyId: sale.companyId,
    type: 'EXPENSE',
    category: 'Sales Reversal / Void',
    amount: sale.total,
    description: `Void Sale ${sale.receiptNumber || saleId.slice(0, 8)}: ${reason}`,
    date: now,
    approvalStatus: 'APPROVED',
    approvedBy: actor.id,
    paymentMethod: sale.paymentMethod,
    referenceId: saleId,
    referenceType: 'REVERSAL',
    createdBy: actor.id,
    createdAt: now,
  };

  const movements: StockMovement[] = [];

  await db.transaction(
    'rw',
    [db.sales, db.products, db.stockMovements, db.transactions],
    async () => {
      await db.sales.update(saleId, {
        paymentStatus: 'VOIDED',
        voidReason: reason,
        voidedBy: actor.id,
        voidedAt: now,
        updatedAt: now,
      });

      for (const item of items) {
        const prod = await db.products.get(item.productId);
        if (prod) {
          const prevQty = Number(prod.quantity || 0);
          const newQty = prevQty + item.quantity;
          await db.products.update(prod.id!, {
            quantity: newQty,
            updatedAt: now,
          });
          movements.push({
            id: crypto.randomUUID(),
            companyId: sale.companyId,
            productId: prod.id!,
            productName: prod.name,
            type: 'REVERSAL',
            quantityDelta: item.quantity,
            previousQty: prevQty,
            newQty,
            referenceId: saleId,
            referenceType: 'REVERSAL',
            actorId: actor.id!,
            actorName: actor.fullName,
            reason: `Sale Voided: ${reason}`,
            createdAt: now,
          });
        }
      }

      if (movements.length > 0) {
        await db.stockMovements.bulkAdd(movements);
      }
      await db.transactions.add(reversalTx);
    }
  );

  await syncWrite({
    companyId: sale.companyId,
    collection: 'sales',
    docId: saleId,
    operation: 'UPDATE',
    payload: {
      paymentStatus: 'VOIDED',
      voidReason: reason,
      voidedBy: actor.id,
      voidedAt: now,
    },
  });

  for (const mv of movements) {
    await syncWrite({
      companyId: sale.companyId,
      collection: 'products',
      docId: mv.productId,
      operation: 'UPDATE',
      payload: { quantity: mv.newQty },
    });
    await syncWrite({
      companyId: sale.companyId,
      collection: 'stockMovements',
      docId: mv.id!,
      operation: 'CREATE',
      payload: mv,
    });
  }

  await syncWrite({
    companyId: sale.companyId,
    collection: 'transactions',
    docId: reversalTx.id!,
    operation: 'CREATE',
    payload: reversalTx,
  });

  await recordAuditLog({
    companyId: sale.companyId,
    actor,
    action: 'SALE_VOIDED',
    entityType: 'SALE',
    entityId: saleId,
    summary: `Voided sale ${sale.receiptNumber || saleId.slice(0, 8)} (${reason})`,
  });
}
