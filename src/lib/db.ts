import Dexie, { type Table } from 'dexie';

export function roundEtb(amount: number): number {
  const safe = Number.isFinite(amount) ? amount : 0;
  return Math.round((safe + Number.EPSILON) * 100) / 100;
}

export interface Company {
  id?: string;
  name: string;
  logo?: string;
  phone?: string;
  email: string;
  address?: string;
  taxId?: string;
  currency?: string;
  taxRate?: number;
  defaultDiscountRate?: number;
  allowedModules?: string[]; // ['inventory', 'pos', 'hr', 'loans', 'expenses', 'purchases', 'accounting', 'payroll']
  ownerUid?: string;
  status?: 'ACTIVE' | 'SUSPENDED';
  createdAt: Date;
  updatedAt?: Date;
  version?: number;
}

export interface User {
  id?: string;
  firebaseUid?: string;
  companyId?: string; // Null for Super Admin
  fullName: string;
  email: string;
  recoveryEmail?: string;
  role: 'SUPER_ADMIN' | 'COMPANY_ADMIN' | 'MANAGER' | 'CASHIER' | 'EMPLOYEE';
  permissions?: string[];
  phone: string;
  address?: string;
  salary?: number;
  departmentId?: string;
  status?: 'ACTIVE' | 'SUSPENDED';
  mustChangePassword?: boolean;
  lastLoginAt?: Date;
  createdAt: Date;
  updatedAt?: Date;
  version?: number;
}

export interface Loan {
  id?: string;
  companyId: string;
  borrowerName: string;
  phone?: string;
  amount: number;
  remainingAmount: number;
  type: 'GIVEN' | 'TAKEN';
  status: 'PENDING' | 'PARTIAL' | 'PAID';
  dueDate?: Date;
  description?: string;
  createdAt: Date;
  updatedAt?: Date;
  version?: number;
}

export interface LoanRepayment {
  id?: string;
  companyId: string;
  loanId: string;
  amount: number;
  paymentMethod: 'CASH' | 'BANK' | 'MOBILE';
  date: Date;
  notes?: string;
  recordedBy?: string;
  createdAt: Date;
}

export interface Department {
  id?: string;
  companyId: string;
  name: string;
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
  version?: number;
}

export interface Product {
  id?: string;
  companyId: string;
  name: string;
  sku?: string;
  categoryId?: string;
  supplierId?: string;
  description?: string;
  quantity: number;
  lowStockThreshold: number;
  costPrice: number;
  sellingPrice: number;
  unit: string;
  createdAt: Date;
  updatedAt?: Date;
  version?: number;
}

export interface StockMovement {
  id?: string;
  companyId: string;
  productId: string;
  productName?: string;
  type: 'SALE' | 'PURCHASE' | 'ADJUSTMENT' | 'REVERSAL' | 'INITIAL';
  quantityDelta: number;
  previousQty: number;
  newQty: number;
  referenceId?: string;
  referenceType?: string;
  actorId: string;
  actorName?: string;
  reason?: string;
  createdAt: Date;
}

export interface Category {
  id?: string;
  companyId: string;
  name: string;
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
  version?: number;
}

export interface Supplier {
  id?: string;
  companyId: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  balance?: number;
  createdAt?: Date;
  updatedAt?: Date;
  version?: number;
}

export interface Sale {
  id?: string;
  companyId: string;
  userId: string;
  cashierName?: string;
  receiptNumber?: string;
  date: Date;
  subtotal?: number;
  tax: number;
  taxRate?: number;
  discount: number;
  total: number;
  paymentMethod: 'CASH' | 'BANK' | 'MOBILE';
  paymentStatus?: 'PAID' | 'VOIDED' | 'REFUNDED' | 'PENDING_SYNC';
  customerName?: string;
  idempotencyKey?: string;
  voidReason?: string;
  voidedBy?: string;
  voidedAt?: Date;
  createdAt: Date;
  updatedAt?: Date;
  version?: number;
}

export interface SaleItem {
  id?: string;
  companyId: string;
  saleId: string;
  productId: string;
  productName?: string;
  quantity: number;
  unitPrice: number;
  costPrice?: number;
  totalPrice: number;
  createdAt?: Date;
}

export interface Purchase {
  id?: string;
  companyId: string;
  supplierId: string;
  supplierName?: string;
  invoiceNumber?: string;
  date: Date;
  subtotal?: number;
  tax?: number;
  total: number;
  paidAmount?: number;
  paymentStatus?: 'UNPAID' | 'PARTIAL' | 'PAID';
  status?: 'DRAFT' | 'ORDERED' | 'RECEIVED' | 'CANCELLED';
  paymentMethod: 'CASH' | 'BANK' | 'MOBILE';
  notes?: string;
  createdBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
  version?: number;
}

export interface PurchaseItem {
  id?: string;
  companyId: string;
  purchaseId: string;
  productId: string;
  productName?: string;
  quantity: number;
  costPrice: number;
  totalPrice?: number;
  createdAt?: Date;
}

export interface SupplierPayment {
  id?: string;
  companyId: string;
  supplierId: string;
  purchaseId?: string;
  amount: number;
  paymentMethod: 'CASH' | 'BANK' | 'MOBILE';
  date: Date;
  notes?: string;
  recordedBy?: string;
  createdAt: Date;
}

export interface Transaction {
  id?: string;
  companyId: string;
  type: 'INCOME' | 'EXPENSE';
  category: string;
  amount: number;
  description?: string;
  date: Date;
  approvalStatus?: 'APPROVED' | 'PENDING' | 'REJECTED';
  approvedBy?: string;
  paymentMethod?: 'CASH' | 'BANK' | 'MOBILE';
  referenceId?: string;
  referenceType?: 'SALE' | 'PURCHASE' | 'PAYROLL' | 'LOAN' | 'REVERSAL' | 'OTHER';
  createdBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
  version?: number;
}

export interface Attendance {
  id?: string;
  employeeId: string;
  companyId: string;
  date: Date;
  checkIn: Date;
  checkOut?: Date;
  status: 'PRESENT' | 'ABSENT' | 'LATE' | 'LEAVE';
  notes?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface Account {
  id?: string;
  companyId: string;
  code: string;
  name: string;
  type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normalBalance: 'DEBIT' | 'CREDIT';
  balance: number;
  isSystem?: boolean;
  createdAt: Date;
  updatedAt?: Date;
}

export interface JournalLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
}

export interface JournalEntry {
  id?: string;
  companyId: string;
  entryNumber: string;
  date: Date;
  description: string;
  referenceId?: string;
  referenceType?: string;
  lines: JournalLine[];
  totalDebit: number;
  totalCredit: number;
  status: 'POSTED' | 'REVERSED';
  reversesEntryId?: string;
  createdBy: string;
  createdAt: Date;
}

export interface PayrollRun {
  id?: string;
  companyId: string;
  periodLabel: string;
  periodStart: Date;
  periodEnd: Date;
  totalGross: number;
  totalDeductions: number;
  totalNet: number;
  status: 'DRAFT' | 'APPROVED' | 'PAID';
  employeeCount: number;
  paidAt?: Date;
  createdBy: string;
  createdAt: Date;
  updatedAt?: Date;
}

export interface Payslip {
  id?: string;
  companyId: string;
  payrollRunId: string;
  employeeId: string;
  employeeName: string;
  baseSalary: number;
  allowances: number;
  deductions: number;
  incomeTax: number;
  pension: number;
  netPay: number;
  daysWorked?: number;
  status: 'PENDING' | 'PAID';
  paidAt?: Date;
  createdAt: Date;
}

export interface AuditLog {
  id?: string;
  companyId: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  metadata?: Record<string, any>;
  createdAt: Date;
}

export interface AppNotification {
  id?: string;
  companyId: string;
  type: 'LOW_STOCK' | 'OVERDUE_LOAN' | 'SYNC_FAILED' | 'EXPENSE_PENDING' | 'PAYROLL_DUE' | 'SYSTEM';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  entityType?: string;
  entityId?: string;
  read: boolean;
  createdAt: Date;
}

export interface SyncQueueItem {
  id?: string;
  companyId: string;
  collection: string;
  docId: string;
  operation: 'CREATE' | 'UPDATE' | 'DELETE';
  payload?: Record<string, any>;
  status: 'PENDING' | 'SYNCING' | 'FAILED' | 'CONFLICT';
  attempts: number;
  lastError?: string;
  idempotencyKey: string;
  createdAt: Date;
  updatedAt: Date;
  nextRetryAt?: Date;
}

export class HulleeDatabase extends Dexie {
  companies!: Table<Company>;
  users!: Table<User>;
  departments!: Table<Department>;
  products!: Table<Product>;
  stockMovements!: Table<StockMovement>;
  categories!: Table<Category>;
  suppliers!: Table<Supplier>;
  sales!: Table<Sale>;
  saleItems!: Table<SaleItem>;
  purchases!: Table<Purchase>;
  purchaseItems!: Table<PurchaseItem>;
  supplierPayments!: Table<SupplierPayment>;
  transactions!: Table<Transaction>;
  attendance!: Table<Attendance>;
  loans!: Table<Loan>;
  loanRepayments!: Table<LoanRepayment>;
  accounts!: Table<Account>;
  journalEntries!: Table<JournalEntry>;
  payrollRuns!: Table<PayrollRun>;
  payslips!: Table<Payslip>;
  auditLogs!: Table<AuditLog>;
  notifications!: Table<AppNotification>;
  syncQueue!: Table<SyncQueueItem>;

  constructor() {
    super('HulleePOS_DB_v4');
    this.version(1).stores({
      companies: 'id, name, email',
      users: 'id, companyId, phone, role',
      departments: 'id, companyId, name',
      products: 'id, companyId, name, categoryId, supplierId',
      categories: 'id, companyId, name',
      suppliers: 'id, companyId, name',
      sales: 'id, companyId, userId, date',
      saleItems: 'id, saleId, productId, companyId',
      purchases: 'id, companyId, supplierId, date',
      purchaseItems: 'id, purchaseId, productId, companyId',
      transactions: 'id, companyId, type, category, date',
      attendance: 'id, employeeId, companyId, date',
      loans: 'id, companyId, borrowerName, type, status',
    });

    this.version(2)
      .stores({
        companies: 'id, name, email, status',
        users: 'id, companyId, phone, email, role, status',
        departments: 'id, companyId, name',
        products: 'id, companyId, name, sku, categoryId, supplierId',
        stockMovements: 'id, companyId, productId, type, referenceId, createdAt',
        categories: 'id, companyId, name',
        suppliers: 'id, companyId, name',
        sales: 'id, companyId, userId, date, paymentStatus, idempotencyKey',
        saleItems: 'id, companyId, saleId, productId',
        purchases: 'id, companyId, supplierId, date, status, paymentStatus',
        purchaseItems: 'id, companyId, purchaseId, productId',
        supplierPayments: 'id, companyId, supplierId, purchaseId, date',
        transactions: 'id, companyId, type, category, date, approvalStatus, referenceId',
        attendance: 'id, employeeId, companyId, date',
        loans: 'id, companyId, borrowerName, type, status, dueDate',
        loanRepayments: 'id, companyId, loanId, date',
        accounts: 'id, companyId, code, type',
        journalEntries: 'id, companyId, entryNumber, date, status, referenceId',
        payrollRuns: 'id, companyId, periodLabel, status, createdAt',
        payslips: 'id, companyId, payrollRunId, employeeId, status',
        auditLogs: 'id, companyId, actorId, entityType, createdAt',
        notifications: 'id, companyId, type, read, createdAt',
        syncQueue: 'id, companyId, collection, docId, status, createdAt, nextRetryAt',
      })
      .upgrade(async (tx) => {
        // Strip legacy plaintext passwordHash and set active status on users
        await tx
          .table('users')
          .toCollection()
          .modify((u: any) => {
            if ('passwordHash' in u) {
              delete u.passwordHash;
            }
            if (!u.status) {
              u.status = 'ACTIVE';
            }
          });

        // Remove hardcoded legacy super-admin-1 record if it used static insecure bootstrap
        try {
          const legacyAdmin = await tx.table('users').get('super-admin-1');
          if (legacyAdmin && legacyAdmin.email === 'admin@hullee.com') {
            await tx.table('users').delete('super-admin-1');
          }
        } catch {
          // Ignore if missing
        }

        // Backfill companyId on saleItems from parent sales
        const sales = await tx.table('sales').toArray();
        const saleCompanyMap = new Map<string, string>(
          sales.filter((s: any) => s.id && s.companyId).map((s: any) => [s.id, s.companyId])
        );
        await tx
          .table('saleItems')
          .toCollection()
          .modify((item: any) => {
            if (!item.companyId && item.saleId && saleCompanyMap.has(item.saleId)) {
              item.companyId = saleCompanyMap.get(item.saleId);
            }
          });

        // Backfill companyId on purchaseItems from parent purchases
        const purchases = await tx.table('purchases').toArray();
        const purchaseCompanyMap = new Map<string, string>(
          purchases.filter((p: any) => p.id && p.companyId).map((p: any) => [p.id, p.companyId])
        );
        await tx
          .table('purchaseItems')
          .toCollection()
          .modify((item: any) => {
            if (!item.companyId && item.purchaseId && purchaseCompanyMap.has(item.purchaseId)) {
              item.companyId = purchaseCompanyMap.get(item.purchaseId);
            }
          });

        // Backfill defaults on companies and sales
        await tx
          .table('companies')
          .toCollection()
          .modify((c: any) => {
            if (!c.currency) c.currency = 'ETB';
            if (c.taxRate === undefined) c.taxRate = 0;
            if (c.defaultDiscountRate === undefined) c.defaultDiscountRate = 0;
            if (!c.status) c.status = 'ACTIVE';
          });

        await tx
          .table('sales')
          .toCollection()
          .modify((s: any) => {
            if (!s.paymentStatus) s.paymentStatus = 'PAID';
            if (s.subtotal === undefined) s.subtotal = s.total || 0;
          });
      });
  }
}

export const db = new HulleeDatabase();
