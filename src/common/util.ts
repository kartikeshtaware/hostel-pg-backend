import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';

export const today = (): string => new Date().toISOString().slice(0, 10);
export const addDays = (d: string | Date, n: number): string => {
  const x = new Date(typeof d === 'string' ? d + 'T00:00:00Z' : d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
export const addMonths = (d: string, n: number): string => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCMonth(x.getUTCMonth() + n);
  return x.toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string): number =>
  Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400000);
export const monthStart = (d = today()): string => d.slice(0, 8) + '01';

export interface PageQuery { page?: number | string; limit?: number | string; q?: string; sort?: string; order?: string }
export function pageOf(q: PageQuery, maxLimit = 100) {
  const page = Math.max(1, parseInt(String(q.page ?? 1), 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(String(q.limit ?? 20), 10) || 20));
  return { page, limit, skip: (page - 1) * limit, take: limit };
}
export const paged = <T>(rows: T[], total: number, p: { page: number; limit: number }) => ({
  data: rows, meta: { page: p.page, limit: p.limit, total, pages: Math.max(1, Math.ceil(total / p.limit)) },
});

export function assertDate(v: string, field = 'date'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v ?? '') || isNaN(new Date(v + 'T00:00:00Z').getTime()))
    throw new BadRequestException({ code: 'INVALID_DATE', message: `${field} must be YYYY-MM-DD` });
  return v;
}

export function csv(rows: Record<string, any>[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v: any) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // CSV/formula injection guard
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

/** Short fingerprint of the house-rules text, so a change forces residents to re-accept. */
export const agreementHash = (t: string | null | undefined): string | null => (t ? createHash('sha256').update(t).digest('hex').slice(0, 16) : null);
