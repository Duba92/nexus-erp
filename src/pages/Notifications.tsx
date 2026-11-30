import { useState } from 'react';
import { db } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import { flushSyncQueue, retryFailedSyncItems } from '@/src/lib/syncQueue';
import { syncWrite } from '@/src/lib/syncQueue';
import { safeFormatDate } from '@/src/lib/pdf';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { Badge } from '@/src/components/ui/badge';
import { Bell, CheckCheck, RefreshCw, AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/src/lib/utils';

export default function Notifications() {
  const { currentCompany, currentUser, syncStatus, pendingSyncCount, failedSyncCount, lastSyncedAt, lastSyncError } =
    useAuthStore();
  const companyId = currentCompany?.id;
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const [isSyncing, setIsSyncing] = useState(false);

  const notifications = useLiveQuery(() => {
    if (companyId) return db.notifications.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.notifications.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const queueItems = useLiveQuery(async () => {
    const items = await db.syncQueue.orderBy('createdAt').reverse().toArray();
    if (isSuperAdmin || !companyId) return items;
    return items.filter((i) => i.companyId === companyId || i.companyId === 'SYSTEM');
  }, [companyId, isSuperAdmin]);

  const handleMarkRead = async (id: string, targetCompanyId: string) => {
    await db.notifications.update(id, { read: true });
    await syncWrite({ companyId: targetCompanyId, collection: 'notifications', docId: id, operation: 'UPDATE', payload: { read: true } });
  };

  const handleMarkAllRead = async () => {
    const unread = (notifications || []).filter((n) => !n.read);
    for (const n of unread) {
      await handleMarkRead(n.id!, n.companyId);
    }
    toast.success('All notifications marked as read');
  };

  const handleRetrySync = async () => {
    setIsSyncing(true);
    try {
      const res = await retryFailedSyncItems(companyId, isSuperAdmin);
      toast.success(`Sync run complete: ${res.synced} synced, ${res.failed} failed`);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleDiscardQueueItem = async (id: string) => {
    await db.syncQueue.delete(id);
    await flushSyncQueue(companyId, isSuperAdmin);
    toast.success('Removed item from sync queue');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <Bell className="h-7 w-7 text-primary" /> Notifications &amp; Sync Center
          </h1>
          <p className="text-muted-foreground">Operational alerts, low-stock warnings, overdue loans, and offline queue reconciliation.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={handleRetrySync} disabled={isSyncing} className="gap-1.5">
            <RefreshCw className={cn('h-4 w-4', isSyncing && 'animate-spin')} />
            Retry Sync ({pendingSyncCount + failedSyncCount})
          </Button>
          <Button variant="outline" size="sm" onClick={handleMarkAllRead} className="gap-1.5">
            <CheckCheck className="h-4 w-4" /> Mark All Read
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center justify-between">
            <span>Cloud Synchronization Queue</span>
            <Badge variant={syncStatus === 'error' ? 'destructive' : syncStatus === 'offline' ? 'secondary' : 'outline'}>
              {syncStatus.toUpperCase()}
            </Badge>
          </CardTitle>
          <CardDescription>
            {lastSyncedAt ? `Last confirmed cloud write: ${safeFormatDate(lastSyncedAt, 'MMM dd, yyyy HH:mm:ss')}` : 'Waiting for initial cloud sync'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {lastSyncError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
              {lastSyncError}
            </div>
          )}
          {!queueItems || queueItems.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-emerald-600">
              <CheckCircle2 className="h-4 w-4" /> No pending offline mutations. Everything is synchronized.
            </div>
          ) : (
            <div className="space-y-2">
              {queueItems.map((q) => (
                <div key={q.id} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
                  <div>
                    <div className="flex items-center gap-2">
                      <Badge variant={q.status === 'CONFLICT' || q.status === 'FAILED' ? 'destructive' : 'secondary'}>
                        {q.status}
                      </Badge>
                      <span className="font-medium">{q.collection}</span>
                      <span className="text-xs text-muted-foreground">{q.operation}</span>
                    </div>
                    {q.lastError && <p className="text-xs text-destructive mt-1">{q.lastError}</p>}
                  </div>
                  {(q.status === 'CONFLICT' || q.status === 'FAILED') && (
                    <Button size="icon" variant="ghost" className="text-destructive" onClick={() => handleDiscardQueueItem(q.id!)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Business Alerts</CardTitle>
          <CardDescription>{(notifications || []).filter((n) => !n.read).length} unread notification(s)</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {(notifications || []).map((n) => (
            <div
              key={n.id}
              className={cn(
                'flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border p-3',
                !n.read && 'bg-primary/5 border-primary/20'
              )}
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className={cn(
                    'h-4 w-4 mt-0.5 shrink-0',
                    n.severity === 'critical' ? 'text-destructive' : n.severity === 'warning' ? 'text-amber-600' : 'text-primary'
                  )}
                />
                <div>
                  <div className="font-medium text-sm flex items-center gap-2">
                    <span>{n.title}</span>
                    {!n.read && <Badge variant="secondary" className="text-[10px]">NEW</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">{n.message}</p>
                  <p className="text-[10px] text-muted-foreground mt-1">{safeFormatDate(n.createdAt, 'MMM dd, yyyy HH:mm')}</p>
                </div>
              </div>
              {!n.read && (
                <Button size="sm" variant="ghost" onClick={() => handleMarkRead(n.id!, n.companyId)}>
                  Mark read
                </Button>
              )}
            </div>
          ))}
          {(!notifications || notifications.length === 0) && (
            <p className="text-sm text-muted-foreground text-center py-6">No notifications right now.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
