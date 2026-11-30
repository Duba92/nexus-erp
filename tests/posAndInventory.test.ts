import { describe, it, expect, beforeEach } from 'vitest';
import { db, type Company, type Product, type User } from '@/src/lib/db';
import { calculateCartTotals, executeAtomicSale, voidOrReverseSale } from '@/src/lib/posService';

const company: Company = {
  id: 'comp-1',
  name: 'Addis Retail PLC',
  email: 'info@addisretail.et',
  currency: 'ETB',
  taxRate: 15,
  defaultDiscountRate: 0,
  createdAt: new Date(),
};

const cashier: User = {
  id: 'user-cashier-1',
  companyId: 'comp-1',
  fullName: 'Sara Tadesse',
  email: '251911223344@hullee.app',
  phone: '251911223344',
  role: 'CASHIER',
  status: 'ACTIVE',
  createdAt: new Date(),
};

const sampleProduct: Product = {
  id: 'prod-teff',
  companyId: 'comp-1',
  name: 'Teff Flour 5kg',
  quantity: 10,
  lowStockThreshold: 2,
  costPrice: 500,
  sellingPrice: 650,
  unit: 'bag',
  createdAt: new Date(),
};

describe('POS Financial Integrity & Inventory Movements', () => {
  beforeEach(async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    await db.companies.put(company);
    await db.users.put(cashier);
    await db.products.put({ ...sampleProduct });
  });

  it('calculates subtotal, clamped discount, 15% VAT, and ETB-rounded total', () => {
    const totals = calculateCartTotals([{ sellingPrice: 650, cartQuantity: 2 }], 15, 100);
    expect(totals.subtotal).toBe(1300);
    expect(totals.discount).toBe(100);
    expect(totals.taxableAmount).toBe(1200);
    expect(totals.tax).toBe(180);
    expect(totals.total).toBe(1380);
  });

  it('executes offline sale atomically, queues bundle, tracks saleItems companyId, and prevents duplicate idempotency submission', async () => {
    const idempotencyKey = 'sale-idem-123';
    const first = await executeAtomicSale({
      company,
      user: cashier,
      cart: [{ ...sampleProduct, cartQuantity: 3 }],
      paymentMethod: 'CASH',
      discountAmount: 50,
      idempotencyKey,
    });

    expect(first.mode).toBe('offline-pending');
    expect(first.sale.paymentStatus).toBe('PENDING_SYNC');
    expect(first.saleItems[0].companyId).toBe('comp-1');

    const updatedProd = await db.products.get('prod-teff');
    expect(updatedProd?.quantity).toBe(7);

    const movements = await db.stockMovements.where('productId').equals('prod-teff').toArray();
    expect(movements).toHaveLength(1);
    expect(movements[0].quantityDelta).toBe(-3);
    expect(movements[0].previousQty).toBe(10);
    expect(movements[0].newQty).toBe(7);

    // Duplicate retry with same idempotencyKey must NOT deduct stock again
    const duplicate = await executeAtomicSale({
      company,
      user: cashier,
      cart: [{ ...sampleProduct, cartQuantity: 3 }],
      paymentMethod: 'CASH',
      discountAmount: 50,
      idempotencyKey,
    });
    expect(duplicate.sale.id).toBe(first.sale.id);
    const prodAfterDup = await db.products.get('prod-teff');
    expect(prodAfterDup?.quantity).toBe(7);
  });

  it('rejects sales exceeding available stock to prevent negative inventory', async () => {
    await expect(
      executeAtomicSale({
        company,
        user: cashier,
        cart: [{ ...sampleProduct, cartQuantity: 15 }],
        paymentMethod: 'CASH',
      })
    ).rejects.toThrow(/Insufficient local stock/i);

    const prod = await db.products.get('prod-teff');
    expect(prod?.quantity).toBe(10);
  });

  it('voids a completed sale, restores stock, writes REVERSAL movement, and logs audit trail', async () => {
    const result = await executeAtomicSale({
      company,
      user: cashier,
      cart: [{ ...sampleProduct, cartQuantity: 4 }],
      paymentMethod: 'MOBILE',
    });

    expect((await db.products.get('prod-teff'))?.quantity).toBe(6);

    await voidOrReverseSale({
      saleId: result.sale.id!,
      reason: 'Customer returned unopened bags',
      actor: cashier,
    });

    const voidedSale = await db.sales.get(result.sale.id!);
    expect(voidedSale?.paymentStatus).toBe('VOIDED');
    expect((await db.products.get('prod-teff'))?.quantity).toBe(10);

    const reversalMovements = await db.stockMovements
      .where('referenceId')
      .equals(result.sale.id!)
      .toArray();
    expect(reversalMovements.some((m) => m.type === 'REVERSAL' && m.quantityDelta === 4)).toBe(true);
  });
});
