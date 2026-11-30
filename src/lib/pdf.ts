import { format } from 'date-fns';
import type jsPDF from 'jspdf';

export interface PdfExportPayload {
  filename: string;
  blobUrl: string;
  downloadUrl?: string;
  inlineUrl?: string;
  uploadPromise: Promise<{ downloadUrl: string; inlineUrl: string } | null>;
}

export function safeDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record.toDate === 'function') {
      const converted = (record.toDate as () => Date)();
      return Number.isNaN(converted.getTime()) ? null : converted;
    }
    if (typeof record.seconds === 'number') {
      const converted = new Date(record.seconds * 1000);
      return Number.isNaN(converted.getTime()) ? null : converted;
    }
    if (typeof record._seconds === 'number') {
      const converted = new Date(record._seconds * 1000);
      return Number.isNaN(converted.getTime()) ? null : converted;
    }
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const converted = new Date(value);
    return Number.isNaN(converted.getTime()) ? null : converted;
  }
  return null;
}

export function safeFormatDate(value: unknown, pattern = 'yyyy-MM-dd'): string {
  const parsed = safeDate(value);
  if (!parsed) return '-';
  try {
    return format(parsed, pattern);
  } catch {
    return '-';
  }
}

export function safeNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
}

export function formatEtb(value: unknown): string {
  return `${safeNumber(value).toLocaleString()} ETB`;
}

export function sanitizePdfFilename(rawFilename: string): string {
  const trimmed = rawFilename.trim() || 'report.pdf';
  const withExt = trimmed.toLowerCase().endsWith('.pdf') ? trimmed : `${trimmed}.pdf`;
  return withExt.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function triggerBlobDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    if (link.parentNode) {
      link.parentNode.removeChild(link);
    }
  }, 150);
}

export function preparePdfExport(doc: jsPDF, rawFilename: string): PdfExportPayload {
  const filename = sanitizePdfFilename(rawFilename);
  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);

  // Trigger synchronous user-gesture download immediately
  triggerBlobDownload(blobUrl, filename);

  // Also stage on same-origin Express server for reliable fallback / new-tab viewing
  const dataUri = doc.output('datauristring');
  const base64 = dataUri.includes(',') ? dataUri.split(',').pop() || '' : '';

  const uploadPromise =
    base64 && typeof navigator !== 'undefined' && navigator.onLine !== false
      ? fetch('/api/pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename, base64 }),
        })
          .then(async (res) => {
            if (!res.ok) return null;
            const data = await res.json();
            if (data?.downloadUrl && data?.inlineUrl) {
              return {
                downloadUrl: String(data.downloadUrl),
                inlineUrl: String(data.inlineUrl),
              };
            }
            return null;
          })
          .catch(() => null)
      : Promise.resolve(null);

  return {
    filename,
    blobUrl,
    uploadPromise,
  };
}
