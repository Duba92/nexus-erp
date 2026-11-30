import { describe, it, expect } from 'vitest';
import { escapeCsvCell } from '@/src/lib/csv';
import { formatEtb, safeDate, sanitizePdfFilename } from '@/src/lib/pdf';
import { computeMonthlyTrend } from '@/src/pages/Dashboard';

describe('Exports, Formatting & Dashboard Trend Helpers', () => {
  it('escapes CSV commas, quotes, and newlines per RFC 4180', () => {
    expect(escapeCsvCell('plain')).toBe('plain');
    expect(escapeCsvCell('Addis, Bole')).toBe('"Addis, Bole"');
    expect(escapeCsvCell('He said "OK"')).toBe('"He said ""OK"""');
    expect(escapeCsvCell(null)).toBe('');
  });

  it('sanitizes PDF filenames and formats ETB safely', () => {
    expect(sanitizePdfFilename(' sales report/2026 ')).toBe('sales_report_2026.pdf');
    expect(sanitizePdfFilename('receipt.pdf')).toBe('receipt.pdf');
    expect(formatEtb(1250)).toContain('1,250 ETB');
    expect(formatEtb(Number.NaN)).toBe('0 ETB');
  });

  it('handles Firestore Timestamp-like objects and computes accurate monthly trends', () => {
    const fromSeconds = safeDate({ seconds: 1700000000 });
    expect(fromSeconds).toBeInstanceOf(Date);
    expect(safeDate('not-a-date')).toBeNull();

    expect(computeMonthlyTrend(0, 0)).toEqual({ label: '0%', direction: 'flat' });
    expect(computeMonthlyTrend(120, 100)).toEqual({ label: '+20%', direction: 'up' });
    expect(computeMonthlyTrend(75, 100)).toEqual({ label: '-25%', direction: 'down' });
  });
});
