/** Money helpers: all arithmetic is done in integer minor units (paise) to avoid float drift. */
export const toMinor = (v: number | string | null | undefined): number => Math.round(Number(v ?? 0) * 100);
export const fromMinor = (m: number): number => Math.round(m) / 100;
export const round2 = (v: number): number => fromMinor(toMinor(v));

/** Split `total` (minor units) into n parts that sum exactly to total. */
export function splitMinor(total: number, n: number): number[] {
  const base = Math.floor(total / n);
  let rem = total - base * n;
  return Array.from({ length: n }, () => base + (rem-- > 0 ? 1 : 0));
}
