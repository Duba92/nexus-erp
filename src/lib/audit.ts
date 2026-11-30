import { db, type AuditLog, type User } from '@/src/lib/db';
import { syncWrite } from '@/src/lib/syncQueue';

export async function recordAuditLog(params: {
  companyId: string;
  actor: Pick<User, 'id' | 'fullName' | 'role'>;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  metadata?: Record<string, any>;
}): Promise<AuditLog> {
  const id = crypto.randomUUID();
  const entry: AuditLog = {
    id,
    companyId: params.companyId || 'SYSTEM',
    actorId: params.actor.id || 'unknown',
    actorName: params.actor.fullName || 'Unknown User',
    actorRole: params.actor.role || 'EMPLOYEE',
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    summary: params.summary,
    metadata: params.metadata,
    createdAt: new Date(),
  };

  await db.auditLogs.put(entry);
  await syncWrite({
    companyId: entry.companyId,
    collection: 'auditLogs',
    docId: id,
    operation: 'CREATE',
    payload: entry,
  });

  return entry;
}
