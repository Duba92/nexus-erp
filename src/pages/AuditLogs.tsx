import { useMemo, useState } from 'react';
import { db } from '@/src/lib/db';
import { useAuthStore } from '@/src/store/useAuthStore';
import { useLiveQuery } from 'dexie-react-hooks';
import { downloadCsv } from '@/src/lib/csv';
import { preparePdfExport, safeFormatDate, type PdfExportPayload } from '@/src/lib/pdf';
import { PdfExportDialog } from '@/src/components/PdfExportDialog';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Input } from '@/src/components/ui/input';
import { Button } from '@/src/components/ui/button';
import { Badge } from '@/src/components/ui/badge';
import { Download, Search, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

export default function AuditLogs() {
  const { currentCompany, currentUser } = useAuthStore();
  const companyId = currentCompany?.id;
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';

  const [search, setSearch] = useState('');
  const [entityFilter, setEntityFilter] = useState('ALL');
  const [pdfExport, setPdfExport] = useState<PdfExportPayload | null>(null);

  const logs = useLiveQuery(() => {
    if (companyId) return db.auditLogs.where('companyId').equals(companyId).reverse().toArray();
    if (isSuperAdmin) return db.auditLogs.reverse().toArray();
    return [];
  }, [companyId, isSuperAdmin]);

  const entityTypes = useMemo(() => {
    const set = new Set((logs || []).map((l) => l.entityType));
    return ['ALL', ...Array.from(set).sort()];
  }, [logs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (logs || []).filter((l) => {
      if (entityFilter !== 'ALL' && l.entityType !== entityFilter) return false;
      if (!q) return true;
      return (
        l.action.toLowerCase().includes(q) ||
        l.actorName.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q) ||
        l.entityType.toLowerCase().includes(q)
      );
    });
  }, [logs, search, entityFilter]);

  const handleExportPdf = () => {
    if (!filtered.length) return toast.error('No audit logs to export.');
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text('ULEE ERP - Immutable Audit Trail', 14, 18);
    autoTable(doc, {
      startY: 26,
      head: [['Timestamp', 'Actor', 'Role', 'Action', 'Entity', 'Summary']],
      body: filtered.slice(0, 200).map((l) => [
        safeFormatDate(l.createdAt, 'yyyy-MM-dd HH:mm'),
        l.actorName,
        l.actorRole,
        l.action,
        l.entityType,
        l.summary,
      ]),
      theme: 'striped',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 7.5 },
    });
    setPdfExport(preparePdfExport(doc, 'audit_logs.pdf'));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <ShieldCheck className="h-7 w-7 text-primary" /> Audit Logs
          </h1>
          <p className="text-muted-foreground">Append-only accountability log of security, inventory, POS, and financial events.</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadCsv(
                'audit_logs.csv',
                ['Timestamp', 'Actor', 'Role', 'Action', 'EntityType', 'EntityId', 'Summary'],
                filtered.map((l) => [
                  safeFormatDate(l.createdAt, 'yyyy-MM-dd HH:mm:ss'),
                  l.actorName,
                  l.actorRole,
                  l.action,
                  l.entityType,
                  l.entityId,
                  l.summary,
                ])
              )
            }
          >
            <Download className="mr-2 h-4 w-4" /> CSV
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportPdf}>
            <Download className="mr-2 h-4 w-4" /> PDF
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle>Activity Events</CardTitle>
            <CardDescription>{filtered.length} recorded event(s)</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="relative">
              <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search actor, action..."
                className="pl-8 w-56 h-9"
              />
            </div>
            <select
              className="h-9 rounded-md border bg-background px-3 text-sm"
              value={entityFilter}
              onChange={(e) => setEntityFilter(e.target.value)}
            >
              {entityTypes.map((type) => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Module</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.slice(0, 100).map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="text-xs whitespace-nowrap">{safeFormatDate(l.createdAt, 'MMM dd, HH:mm:ss')}</TableCell>
                  <TableCell>
                    <div className="font-medium text-sm">{l.actorName}</div>
                    <div className="text-[10px] text-muted-foreground">{l.actorRole}</div>
                  </TableCell>
                  <TableCell><Badge variant="outline" className="font-mono text-[10px]">{l.action}</Badge></TableCell>
                  <TableCell className="text-xs font-medium">{l.entityType}</TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-md">{l.summary}</TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 && (
                <TableRow><TableCell colSpan={5} className="text-center h-24 text-muted-foreground">No audit events match your filters.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <PdfExportDialog exportData={pdfExport} onClose={() => setPdfExport(null)} />
    </div>
  );
}
