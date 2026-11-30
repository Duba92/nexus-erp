# Nexus ERP (Ulee) Security & Authorization Specification

## 1. Identity & Authentication Invariants
- All Firestore access requires a verified, non-anonymous Firebase Authentication token (`request.auth != null && request.auth.token.firebase.sign_in_provider != 'anonymous'`).
- Raw passwords (`passwordHash` or equivalent) are prohibited in Firestore, IndexedDB, Zustand, and localStorage.
- Active status enforcement: `users/{uid}.status` must be `'ACTIVE'` (or unset for legacy records prior to migration) for company-scoped data access.
- Super Admin trust anchor:
  - Verified bootstrap identity: `request.auth.token.email == 'dubadida90@gmail.com' && request.auth.token.email_verified == true`.
  - Trusted admin registry: `/admins/{uid}` (readable/writable exclusively by existing Super Admins).

## 2. Authorization Matrix

| Collection | SUPER_ADMIN | COMPANY_ADMIN | MANAGER | CASHIER | EMPLOYEE |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/admins/{adminId}` | Read / Write | None | None | None | None |
| `/companies/{companyId}` | Read / Write / Delete | Read / Update own company (not status/ownerUid) | Read own company | Read own company | Read own company |
| `/users/{userId}` | Read / Write / Delete | Read/Create/Update/Delete own company staff (`MANAGER`/`CASHIER`/`EMPLOYEE`) | Read own company users | Read/Update safe self profile only | Read/Update safe self profile only |
| `/departments`, `/categories`, `/suppliers` | Full | Read/Write own company | Read/Write own company | Read own company | Read own company |
| `/products` | Full | Full own company | Full own company | Read + stock decrement >= 0 on sale | Read own company (or inventory perm) |
| `/stockMovements` | Read / Create | Read / Create own company (append-only) | Read / Create own company (append-only) | Create on sale/reversal own company | Read if inventory perm |
| `/sales` | Read / Void | Read / Create / Void own company | Read / Create / Void own company | Read / Create own sale (`userId == uid`) | Read / Create if `pos` perm |
| `/saleItems` | Read / Create | Read / Create own company | Read / Create own company | Read / Create own company | Read / Create if `pos` perm |
| `/purchases`, `/purchaseItems`, `/supplierPayments` | Full | Full own company | Full own company | None | None |
| `/transactions` | Full | Full own company | Full own company | Create own company income/expense | Create if permitted |
| `/loans`, `/loanRepayments` | Full | Full own company | Full own company | None | None |
| `/attendance` | Full | Full own company | Full own company | Read/Create own attendance | Read/Create own attendance |
| `/accounts` | Full | Read / Write own company | Read / Write own company | None | None |
| `/journalEntries` | Read / Create / Mark Reversed | Read / Create / Mark Reversed own company | Read / Create own company | Read/Create system POS posting | None |
| `/payrollRuns` | Full | Full own company | Read / Draft own company | None | None |
| `/payslips` | Full | Full own company | Read / Draft own company | Read own payslip (`employeeId == uid`) | Read own payslip (`employeeId == uid`) |
| `/auditLogs` | Read / Create | Read / Create own company (append-only) | Read / Create own company | Create own company | Create own company |
| `/notifications` | Full | Read / Update / Create own company | Read / Update / Create own company | Read / Update own company | Read / Update own company |

## 3. Critical Invariants & Anti-Escalation Guards
1. Self-registration (`/register`) creates a company with `ownerUid == request.auth.uid` first, then creates `users/{request.auth.uid}` with `role == 'COMPANY_ADMIN'` only if `companies/{companyId}.ownerUid == request.auth.uid`. Nobody can self-register into another user's company.
2. Users updating their own `/users/{uid}` profile may only modify `fullName`, `phone`, `address`, `updatedAt`, `lastLoginAt` (`diff().affectedKeys().hasOnly([...])`) and can never alter `role`, `companyId`, `permissions`, `salary`, or `status`.
3. Company Admins may only assign roles in `['MANAGER', 'CASHIER', 'EMPLOYEE']` and must keep `companyId == callerCompanyId`.
4. `stockMovements`, `auditLogs`, and `journalEntries` forbid `delete` to preserve accounting and compliance auditability (`journalEntries` allows transitioning `status` from `'POSTED'` to `'REVERSED'` via reversal entries).
5. `products.quantity` must always remain `>= 0` on updates.
6. Every company-scoped record requires `companyId is string && companyId.size() > 0` (including `saleItems` and `purchaseItems`).
7. No document in `users` may ever contain `passwordHash`, `password`, or secret fields.
