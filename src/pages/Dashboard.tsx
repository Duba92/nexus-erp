import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '@/src/store/useAuthStore';
import { db, roundEtb } from '@/src/lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/src/components/ui/card';
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
} from 'recharts';
import {
  TrendingUp,
  TrendingDown,
  Package,
  ShoppingCart,
  CircleDollarSign,
  ArrowUpRight,
  ArrowDownRight,
  AlertTriangle,
  HandCoins,
  RefreshCw,
} from 'lucide-react';
import { Badge } from '@/src/components/ui/badge';
import { Button } from '@/src/components/ui/button';
import { cn } from '@/src/lib/utils';

import { useTranslation } from '@/src/lib/i18n';
import { safeDate, safeFormatDate } from '@/src/lib/pdf';

interface TrendMetric {
  label: string;
  direction: 'up' | 'down' | 'flat';
}

export function computeMonthlyTrend(current: number, previous: number, decimals = 1): TrendMetric {
  if (previous === 0) {
    if (current === 0) {
      return { label: '0%', direction: 'flat' };
    }
    return {
      label: current > 0 ? '+100%' : '-100%',
      direction: current > 0 ? 'up' : 'down',
    };
  }

  const rawPct = ((current - previous) / Math.abs(previous)) * 100;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(rawPct * factor) / factor;

  if (rounded === 0) {
    return { label: '0%', direction: 'flat' };
  }

  const formatted = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(decimals);
  return {
    label: rounded > 0 ? `+${formatted}%` : `${formatted}%`,
    direction: rounded > 0 ? 'up' : 'down',
  };
}

export default function Dashboard() {
  const { currentUser, currentCompany, pendingSyncCount, failedSyncCount, syncStatus } = useAuthStore();
  const { t, formatCurrency } = useTranslation();
  const [timeframe, setTimeframe] = useState<'week' | 'year'>('week');
  const companyId = currentCompany?.id;

  const salesStats = useLiveQuery(async () => {
    const allSales = companyId
      ? await db.sales.where('companyId').equals(companyId).toArray()
      : await db.sales.toArray();
    const activeSales = allSales.filter((s) => s.paymentStatus !== 'VOIDED');

    const now = new Date();
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    let thisMonthCount = 0;
    let lastMonthCount = 0;

    for (const sale of activeSales) {
      const d = safeDate(sale.date) ?? safeDate(sale.createdAt);
      if (!d) continue;
      if (d >= startOfThisMonth && d < startOfNextMonth) {
        thisMonthCount += 1;
      } else if (d >= startOfLastMonth && d < startOfThisMonth) {
        lastMonthCount += 1;
      }
    }

    return {
      totalCount: activeSales.length,
      trend: computeMonthlyTrend(thisMonthCount, lastMonthCount, 1),
    };
  }, [companyId]);

  const inventoryAlerts = useLiveQuery(async () => {
    const prods = companyId
      ? await db.products.where('companyId').equals(companyId).toArray()
      : await db.products.toArray();
    const lowStock = prods.filter((p) => p.quantity <= p.lowStockThreshold);
    return {
      totalCount: prods.length,
      lowStockItems: lowStock.slice(0, 6),
      lowStockCount: lowStock.length,
    };
  }, [companyId]);

  const loanStats = useLiveQuery(async () => {
    const loans = companyId
      ? await db.loans.where('companyId').equals(companyId).toArray()
      : await db.loans.toArray();
    const open = loans.filter((l) => l.status !== 'PAID');
    const receivable = roundEtb(open.filter((l) => l.type === 'GIVEN').reduce((s, l) => s + l.remainingAmount, 0));
    const payable = roundEtb(open.filter((l) => l.type === 'TAKEN').reduce((s, l) => s + l.remainingAmount, 0));
    return { receivable, payable, openCount: open.length };
  }, [companyId]);

  const financialStats = useLiveQuery(async () => {
    const transactions = companyId
      ? await db.transactions.where('companyId').equals(companyId).toArray()
      : await db.transactions.toArray();

    const approvedTx = transactions.filter((tx) => tx.approvalStatus !== 'REJECTED' && tx.approvalStatus !== 'PENDING');

    const now = new Date();
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    let totalIncome = 0;
    let totalExpenses = 0;
    let thisMonthNet = 0;
    let lastMonthNet = 0;

    for (const tx of approvedTx) {
      const signed = tx.type === 'INCOME' ? tx.amount : -tx.amount;
      if (tx.type === 'INCOME') totalIncome += tx.amount;
      else totalExpenses += tx.amount;

      const d = safeDate(tx.date);
      if (!d) continue;
      if (d >= startOfThisMonth && d < startOfNextMonth) {
        thisMonthNet += signed;
      } else if (d >= startOfLastMonth && d < startOfThisMonth) {
        lastMonthNet += signed;
      }
    }

    return {
      totalIncome: roundEtb(totalIncome),
      totalExpenses: roundEtb(totalExpenses),
      netProfit: roundEtb(totalIncome - totalExpenses),
      revenueTrend: computeMonthlyTrend(thisMonthNet, lastMonthNet, 1),
    };
  }, [companyId]);

  const recentTransactions = useLiveQuery(
    () =>
      companyId
        ? db.transactions.where('companyId').equals(companyId).reverse().limit(6).toArray()
        : db.transactions.reverse().limit(6).toArray(),
    [companyId]
  );

  const chartData = useLiveQuery(async () => {
    const allTx = companyId
      ? await db.transactions.where('companyId').equals(companyId).toArray()
      : await db.transactions.toArray();
    const now = new Date();

    if (timeframe === 'week') {
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const data = [];

      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(now.getDate() - i);
        d.setHours(0, 0, 0, 0);
        const nextD = new Date(d);
        nextD.setDate(d.getDate() + 1);

        const dayTx = allTx.filter((tx) => {
          const txDate = safeDate(tx.date);
          return txDate !== null && txDate >= d && txDate < nextD && tx.type === 'INCOME';
        });

        data.push({
          name: days[d.getDay()],
          revenue: roundEtb(dayTx.reduce((acc, tx) => acc + tx.amount, 0)),
        });
      }
      return data;
    } else {
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const data = [];
      const currentYear = now.getFullYear();

      for (let m = 0; m < 12; m++) {
        const monthTx = allTx.filter((tx) => {
          const txDate = safeDate(tx.date);
          return txDate !== null && txDate.getFullYear() === currentYear && txDate.getMonth() === m && tx.type === 'INCOME';
        });

        data.push({
          name: months[m],
          revenue: roundEtb(monthTx.reduce((acc, tx) => acc + tx.amount, 0)),
        });
      }
      return data;
    }
  }, [companyId, timeframe]);

  const revenueTrend = financialStats?.revenueTrend ?? { label: '0%', direction: 'flat' as const };
  const salesTrend = salesStats?.trend ?? { label: '0%', direction: 'flat' as const };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-3xl font-bold tracking-tight">
            {t('welcome_back')}, {currentUser?.fullName}
          </h1>
          <p className="text-muted-foreground">
            {currentCompany ? `${t('managing')} ${currentCompany.name}` : t('system_overview')}
          </p>
        </div>
        {(pendingSyncCount > 0 || failedSyncCount > 0 || syncStatus === 'offline') && (
          <Link to="/notifications">
            <Button variant="outline" size="sm" className="gap-2 border-amber-300 bg-amber-50/50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              <RefreshCw className={cn('h-4 w-4', syncStatus === 'syncing' && 'animate-spin')} />
              {syncStatus === 'offline'
                ? `Offline (${pendingSyncCount} queued)`
                : failedSyncCount > 0
                ? `${failedSyncCount} Sync Error(s)`
                : `${pendingSyncCount} Pending Sync`}
            </Button>
          </Link>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Net Cash Surplus</CardTitle>
            <CircleDollarSign className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{formatCurrency(financialStats?.netProfit || 0)}</div>
            <p className="text-xs text-muted-foreground">
              <span
                className={cn(
                  'inline-flex items-center font-medium',
                  revenueTrend.direction === 'up' && 'text-emerald-600',
                  revenueTrend.direction === 'down' && 'text-destructive',
                  revenueTrend.direction === 'flat' && 'text-muted-foreground'
                )}
              >
                {revenueTrend.label}
                {revenueTrend.direction === 'up' && <ArrowUpRight className="ml-0.5 h-3 w-3" />}
                {revenueTrend.direction === 'down' && <ArrowDownRight className="ml-0.5 h-3 w-3" />}
              </span>{' '}
              {t('from_last_month')}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('sales')}</CardTitle>
            <ShoppingCart className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{salesStats?.totalCount || 0}</div>
            <p className="text-xs text-muted-foreground">
              <span
                className={cn(
                  'inline-flex items-center font-medium',
                  salesTrend.direction === 'up' && 'text-emerald-600',
                  salesTrend.direction === 'down' && 'text-destructive',
                  salesTrend.direction === 'flat' && 'text-muted-foreground'
                )}
              >
                {salesTrend.label}
                {salesTrend.direction === 'up' && <ArrowUpRight className="ml-0.5 h-3 w-3" />}
                {salesTrend.direction === 'down' && <ArrowDownRight className="ml-0.5 h-3 w-3" />}
              </span>{' '}
              {t('from_last_month')}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('total_expenses')}</CardTitle>
            <TrendingDown className="h-4 w-4 text-destructive" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive tabular-nums">{formatCurrency(financialStats?.totalExpenses || 0)}</div>
            <p className="text-xs text-muted-foreground">Income: {formatCurrency(financialStats?.totalIncome || 0)}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('products')}</CardTitle>
            <Package className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{inventoryAlerts?.totalCount || 0}</div>
            <p className={cn('text-xs', (inventoryAlerts?.lowStockCount || 0) > 0 ? 'text-amber-600 font-medium' : 'text-muted-foreground')}>
              {inventoryAlerts?.lowStockCount || 0} low stock alert(s)
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Outstanding Loans</CardTitle>
            <HandCoins className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{formatCurrency(loanStats?.receivable || 0)}</div>
            <p className="text-xs text-muted-foreground">
              Payable: {formatCurrency(loanStats?.payable || 0)} ({loanStats?.openCount || 0} open)
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-7">
        <Card className="lg:col-span-4">
          <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between space-y-2 sm:space-y-0">
            <div>
              <CardTitle>{t('sales_over_time')}</CardTitle>
              <CardDescription>
                {timeframe === 'week' ? t('daily_sales_performance') : 'Monthly revenue performance for the current year.'}
              </CardDescription>
            </div>
            <div className="flex bg-muted p-1 rounded-lg self-start sm:self-auto">
              <button
                type="button"
                className={cn(
                  'px-3 py-1 text-xs font-medium rounded-md transition-all',
                  timeframe === 'week' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setTimeframe('week')}
              >
                7 Days
              </button>
              <button
                type="button"
                className={cn(
                  'px-3 py-1 text-xs font-medium rounded-md transition-all',
                  timeframe === 'year' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setTimeframe('year')}
              >
                Yearly
              </button>
            </div>
          </CardHeader>
          <CardContent className="pl-2">
            <div className="h-[320px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.35} />
                  <XAxis dataKey="name" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis fontSize={12} tickLine={false} axisLine={false} tickFormatter={(value) => `${value}`} />
                  <Tooltip contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.12)' }} />
                  <Area
                    type="monotone"
                    dataKey="revenue"
                    stroke="hsl(var(--primary))"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#colorRevenue)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>{t('recent_transactions')}</CardTitle>
            <CardDescription>Latest financial movements across sales and expenses.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {recentTransactions && recentTransactions.length > 0 ? (
                recentTransactions.map((tx) => (
                  <div key={tx.id} className="flex items-center gap-3">
                    <div
                      className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
                        tx.type === 'INCOME' ? 'bg-emerald-500/10' : 'bg-destructive/10'
                      )}
                    >
                      {tx.type === 'INCOME' ? (
                        <TrendingUp className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <TrendingDown className="h-4 w-4 text-destructive" />
                      )}
                    </div>
                    <div className="flex flex-1 flex-col overflow-hidden">
                      <p className="truncate text-sm font-medium">{tx.category}</p>
                      <p className="text-xs text-muted-foreground">{safeFormatDate(tx.date, 'MMM dd, yyyy')}</p>
                    </div>
                    <div className="text-right">
                      <p className={cn('text-sm font-bold tabular-nums', tx.type === 'INCOME' ? 'text-emerald-600' : 'text-destructive')}>
                        {tx.type === 'INCOME' ? '+' : '-'}{formatCurrency(tx.amount)}
                      </p>
                      <Badge variant="outline" className="text-[10px] leading-none uppercase">
                        {tx.referenceType || 'OTHER'}
                      </Badge>
                    </div>
                  </div>
                ))
              ) : (
                <div className="flex h-40 flex-col items-center justify-center text-center text-muted-foreground">
                  <p>{t('no_recent_activity')}</p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {inventoryAlerts && inventoryAlerts.lowStockItems.length > 0 && (
        <Card className="border-amber-200 dark:border-amber-900">
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              <div>
                <CardTitle className="text-base">Low Stock Attention Needed</CardTitle>
                <CardDescription>{inventoryAlerts.lowStockCount} product(s) at or below reorder threshold.</CardDescription>
              </div>
            </div>
            <Link to="/inventory">
              <Button variant="outline" size="sm">Manage Stock</Button>
            </Link>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {inventoryAlerts.lowStockItems.map((item) => (
              <div key={item.id} className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <span className="font-medium truncate pr-2">{item.name}</span>
                <Badge variant={item.quantity <= 0 ? 'destructive' : 'secondary'} className="tabular-nums shrink-0">
                  {item.quantity} {item.unit}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
