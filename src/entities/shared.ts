import { Column, ColumnOptions } from 'typeorm';

export const numTransformer = {
  to: (v?: number | null) => v,
  from: (v?: string | null) => (v === null || v === undefined ? v : parseFloat(v)),
};

/** numeric(12,2) money column that is returned to JS as a number. */
export const Money = (opts: ColumnOptions = {}) =>
  Column({ type: 'numeric', precision: 12, scale: 2, transformer: numTransformer, default: 0, ...opts });

export const Dec = (precision = 12, scale = 3, opts: ColumnOptions = {}) =>
  Column({ type: 'numeric', precision, scale, transformer: numTransformer, default: 0, ...opts });
