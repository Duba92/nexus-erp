import React, { useEffect, useState } from 'react';
import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useTranslation } from '@/src/lib/i18n';
import { db } from '@/src/lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  LayoutDashboard,
  Building2,
  Package,
  ShoppingCart,
  Users,
  Settings,
  LogOut,
  User,
  ChevronRight,
  Menu,
  Download,
  HandCoins,
  ReceiptText,
  BarChart3,
  UserRound,
  ShoppingBag,
  BookOpen,
  Banknote,
  ShieldCheck,
  Bell,
  WifiOff,
  RefreshCw,
} from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/src/components/ui/dropdown-menu';
import { Avatar, AvatarFallback } from '@/src/components/ui/avatar';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/src/components/ui/sheet';
import { ScrollArea } from '@/src/components/ui/scroll-area';
import { Badge } from '@/src/components/ui/badge';

const navItems: { nameKey: string; path: string; icon: any; roles?: string[] }[] = [
  { nameKey: 'dashboard', path: '/', icon: LayoutDashboard },
  { nameKey: 'companies', path: '/companies', icon: Building2, roles: ['SUPER_ADMIN'] },
  { nameKey: 'users', path: '/users', icon: UserRound, roles: ['SUPER_ADMIN'] },
  { nameKey: 'pos', path: '/pos', icon: ShoppingCart },
  { nameKey: 'inventory', path: '/inventory', icon: Package },
  { nameKey: 'purchases', path: '/purchases', icon: ShoppingBag, roles: ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER'] },
  { nameKey: 'expenses', path: '/expenses', icon: ReceiptText },
  { nameKey: 'loans', path: '/loans', icon: HandCoins, roles: ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER'] },
  { nameKey: 'employees', path: '/employees', icon: Users, roles: ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER'] },
  { nameKey: 'payroll', path: '/payroll', icon: Banknote, roles: ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER'] },
  { nameKey: 'accounting', path: '/accounting', icon: BookOpen, roles: ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER'] },
  { nameKey: 'reports', path: '/reports', icon: BarChart3 },
  { nameKey: 'audit_logs', path: '/audit-logs', icon: ShieldCheck, roles: ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER'] },
  { nameKey: 'notifications', path: '/notifications', icon: Bell },
];

export default function DashboardLayout() {
  const { currentUser, currentCompany, logout, syncStatus, pendingSyncCount, failedSyncCount } = useAuthStore();
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);

  const unreadAlertsCount = useLiveQuery(async () => {
    if (!currentUser) return 0;
    const all = currentCompany?.id
      ? await db.notifications.where('companyId').equals(currentCompany.id).toArray()
      : await db.notifications.toArray();
    return all.filter((n) => !n.read).length;
  }, [currentCompany?.id, currentUser?.id]);

  useEffect(() => {
    const handler = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);

    const ua = navigator.userAgent || '';
    const isIos = /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;
    const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone;
    if (isIos && !isStandalone) {
      setShowIosGuide(true);
    }

    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstall = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
      }
    }
  };

  const filteredNavItems = navItems.filter((item) => {
    if (!currentUser) return false;

    if (item.roles && !item.roles.includes(currentUser.role)) {
      return false;
    }

    const moduleMap: Record<string, string> = {
      '/pos': 'pos',
      '/inventory': 'inventory',
      '/purchases': 'inventory',
      '/employees': 'hr',
      '/payroll': 'hr',
      '/loans': 'loans',
      '/expenses': 'expenses',
    };

    const moduleKey = moduleMap[item.path];
    if (moduleKey && currentCompany?.allowedModules && !currentCompany.allowedModules.includes(moduleKey)) {
      if (currentUser.role !== 'SUPER_ADMIN') {
        return false;
      }
    }

    if (currentUser.role === 'SUPER_ADMIN') return true;
    if (currentUser.role === 'COMPANY_ADMIN') return true;

    const featureMap: Record<string, string> = {
      '/inventory': 'inventory',
      '/purchases': 'inventory',
      '/pos': 'pos',
      '/employees': 'hr',
      '/payroll': 'hr',
      '/reports': 'sales',
      '/loans': 'loans',
      '/expenses': 'expenses',
    };

    const featureKey = featureMap[item.path];
    return !featureKey || Boolean(currentUser.permissions?.includes(featureKey));
  });

  const primaryMobileItems = filteredNavItems.slice(0, 4);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const badgeTotal = (unreadAlertsCount || 0) + failedSyncCount;

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 flex-col border-r bg-muted/30 md:flex">
        <div className="flex h-16 items-center px-6 border-b">
          <Link to="/" className="flex items-center gap-2 font-bold text-xl">
            <Building2 className="h-6 w-6 text-primary" />
            <span>Ulee</span>
          </Link>
        </div>
        <ScrollArea className="flex-1 px-3">
          <nav className="flex flex-col gap-1 py-4">
            {filteredNavItems.map((item) => (
              <Link
                key={item.path}
                to={item.path}
                className={cn(
                  'flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors hover:bg-muted',
                  location.pathname === item.path ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'text-muted-foreground'
                )}
              >
                <span className="flex items-center gap-3">
                  <item.icon className="h-4 w-4" />
                  {t(item.nameKey as any)}
                </span>
                {item.path === '/notifications' && badgeTotal > 0 && (
                  <Badge variant={failedSyncCount > 0 ? 'destructive' : 'secondary'} className="text-[10px] px-1.5 py-0">
                    {badgeTotal}
                  </Badge>
                )}
              </Link>
            ))}
          </nav>
        </ScrollArea>
        <div className="p-4 border-t">
          <div className="flex items-center gap-3 rounded-lg bg-card p-3 shadow-sm">
            <Avatar className="h-9 w-9">
              <AvatarFallback>{currentUser?.fullName?.charAt(0) || 'U'}</AvatarFallback>
            </Avatar>
            <div className="flex flex-col overflow-hidden">
              <span className="truncate text-sm font-medium">{currentUser?.fullName}</span>
              <span className="truncate text-xs text-muted-foreground capitalize">
                {currentUser?.role?.replace('_', ' ')}
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-16 items-center justify-between border-b bg-background/95 backdrop-blur px-4 md:px-6 sticky top-0 z-40">
          <div className="flex items-center gap-3 min-w-0">
            <div className="md:hidden flex items-center gap-2 font-bold text-lg text-primary">
              <Building2 className="h-5 w-5" />
              <span>Ulee</span>
            </div>
            <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground truncate">
              {currentCompany ? (
                <>
                  <span className="text-foreground truncate max-w-[140px] sm:max-w-xs">{currentCompany.name}</span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </>
              ) : currentUser?.role === 'SUPER_ADMIN' ? (
                <>
                  <span className="text-foreground hidden sm:inline">{t('system_overview')}</span>
                  <ChevronRight className="h-4 w-4 hidden sm:inline" />
                </>
              ) : null}
              <span className="truncate">
                {t((navItems.find((i) => i.path === location.pathname)?.nameKey || 'dashboard') as any)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {syncStatus === 'offline' && (
              <Link to="/notifications">
                <Badge variant="secondary" className="gap-1 text-xs">
                  <WifiOff className="h-3 w-3" /> Offline
                </Badge>
              </Link>
            )}
            {(pendingSyncCount > 0 || failedSyncCount > 0) && syncStatus !== 'offline' && (
              <Link to="/notifications">
                <Badge variant={failedSyncCount > 0 ? 'destructive' : 'outline'} className="gap-1 text-xs">
                  <RefreshCw className={cn('h-3 w-3', syncStatus === 'syncing' && 'animate-spin')} />
                  {failedSyncCount > 0 ? `${failedSyncCount} Error` : `${pendingSyncCount} Syncing`}
                </Badge>
              </Link>
            )}

            {deferredPrompt && (
              <Button variant="outline" size="sm" onClick={handleInstall} className="hidden md:flex gap-1.5">
                <Download className="h-4 w-4" />
                Install App
              </Button>
            )}

            <Link to="/notifications" className="relative p-2 rounded-full hover:bg-muted">
              <Bell className="h-4 w-4 text-muted-foreground" />
              {badgeTotal > 0 && (
                <span className="absolute -top-0.5 -right-0.5 h-4 min-w-4 rounded-full bg-destructive text-[10px] text-white flex items-center justify-center px-1">
                  {badgeTotal}
                </span>
              )}
            </Link>

            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" className="relative h-9 w-9 rounded-full p-0" />}>
                <Avatar className="h-9 w-9">
                  <AvatarFallback>{currentUser?.fullName?.charAt(0) || 'U'}</AvatarFallback>
                </Avatar>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56" align="end">
                <DropdownMenuLabel className="font-normal">
                  <div className="flex flex-col space-y-1">
                    <p className="text-sm font-medium leading-none">{currentUser?.fullName}</p>
                    <p className="text-xs leading-none text-muted-foreground">{currentUser?.phone || currentUser?.email}</p>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => navigate('/profile')}>
                  <User className="mr-2 h-4 w-4" />
                  <span>{t('profile')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate('/settings')}>
                  <Settings className="mr-2 h-4 w-4" />
                  <span>{t('settings')}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleLogout} className="text-destructive focus:text-destructive">
                  <LogOut className="mr-2 h-4 w-4" />
                  <span>{t('logout')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {showIosGuide && (
          <div className="bg-primary/5 border-b px-4 py-1.5 text-xs flex items-center justify-between text-muted-foreground">
            <span>Install Ulee on iOS: tap Safari Share, then &ldquo;Add to Home Screen&rdquo;.</span>
            <button type="button" onClick={() => setShowIosGuide(false)} className="font-medium underline ml-2">
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 overflow-auto bg-muted/10 p-4 md:p-6 pb-24 md:pb-6">
          <Outlet />
        </main>

        {/* Mobile Bottom Navigation */}
        <nav className="fixed bottom-0 left-0 z-50 w-full h-16 bg-background/95 backdrop-blur border-t md:hidden flex items-center justify-around px-2">
          {primaryMobileItems.map((item) => (
            <Link
              key={item.path}
              to={item.path}
              className={cn(
                'flex flex-col items-center justify-center p-2 rounded-xl transition-all',
                location.pathname === item.path ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted'
              )}
              title={t(item.nameKey as any)}
            >
              <item.icon className="h-5 w-5" strokeWidth={location.pathname === item.path ? 2.5 : 2} />
              <span className="text-[10px] mt-0.5 truncate max-w-[56px]">{t(item.nameKey as any)}</span>
            </Link>
          ))}

          <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
            <SheetTrigger
              render={
                <button
                  type="button"
                  className="flex flex-col items-center justify-center p-2 rounded-xl text-muted-foreground hover:bg-muted"
                />
              }
            >
              <Menu className="h-5 w-5" />
              <span className="text-[10px] mt-0.5">More</span>
            </SheetTrigger>
            <SheetContent side="right" className="w-72">
              <SheetHeader>
                <SheetTitle>All ERP Modules</SheetTitle>
              </SheetHeader>
              <ScrollArea className="h-[calc(100vh-8rem)] px-2">
                <div className="flex flex-col gap-1 py-2">
                  {filteredNavItems.map((item) => (
                    <Link
                      key={item.path}
                      to={item.path}
                      onClick={() => setIsMobileMenuOpen(false)}
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium',
                        location.pathname === item.path ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
                      )}
                    >
                      <item.icon className="h-4 w-4" />
                      <span>{t(item.nameKey as any)}</span>
                    </Link>
                  ))}
                  <Link
                    to="/settings"
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-muted"
                  >
                    <Settings className="h-4 w-4" />
                    <span>{t('settings')}</span>
                  </Link>
                </div>
              </ScrollArea>
            </SheetContent>
          </Sheet>
        </nav>
      </div>
    </div>
  );
}
