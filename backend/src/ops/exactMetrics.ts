export type Exact = number | string | null;
export const integer = (v: unknown): bigint | null => v == null ? null : BigInt(String(v));
export const exact = (v: bigint | null): Exact => v === null ? null : v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : v.toString();
export function ratio(n: bigint | null, d: bigint | null, places = 2): Exact {
  if (n === null || d === null || d === 0n) return null;
  const scale = 10n ** BigInt(places), negative = (n < 0n) !== (d < 0n);
  const a = n < 0n ? -n : n, b = d < 0n ? -d : d;
  const rounded = (a * scale * 2n + b) / (2n * b) * (negative ? -1n : 1n);
  if (rounded <= BigInt(Number.MAX_SAFE_INTEGER) && rounded >= BigInt(Number.MIN_SAFE_INTEGER)) return Number(rounded) / Number(scale);
  const sign = rounded < 0n ? '-' : '', digits = (rounded < 0n ? -rounded : rounded).toString().padStart(places + 1, '0');
  return places ? `${sign}${digits.slice(0, -places)}.${digits.slice(-places)}` : `${sign}${digits}`;
}
export const difference = (a: unknown, b: unknown) => a == null || b == null ? null : exact(integer(a)! - integer(b)!);
export function change(a: Exact, b: Exact) {
  // Values may include rounded percentages; parse their decimal representation exactly.
  const scaled = (x: Exclude<Exact, null>) => { const [whole, frac = ''] = String(x).split('.'); return BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2)) * (String(x).startsWith('-') ? -1n : 1n); };
  if (a === null || b === null) return { current: a, previous: b, difference: null, percent: null };
  const x = scaled(a), y = scaled(b);
  return { current: a, previous: b, difference: ratio(x-y,100n), percent: y > 0n ? ratio((x-y)*100n,y) : null };
}
