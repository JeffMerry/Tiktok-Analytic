import { IS_STAGING_V2 } from './config';

export type Metric = number | string | null;
const integerPattern = /^-?\d+$/;
const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?$/;
export function metricInteger(value: Metric | undefined): bigint | null {
  if (value == null || typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const text = String(value);
  return integerPattern.test(text) ? BigInt(text) : null;
}
/** Preserve decimal strings: never route an unsafe counter through Number. */
export function formatMetric(value: Metric | undefined, places?: number): string {
  if (value == null) return '—';
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return '—';
    return value.toLocaleString('th-TH', places === undefined ? { maximumFractionDigits: 2 } : { minimumFractionDigits: places, maximumFractionDigits: places });
  }
  const match = value.match(decimalPattern);
  if (!match) return '—';
  const [,sign,whole,fraction = ''] = match;
  const grouped = BigInt(whole).toLocaleString('th-TH');
  const decimals = places === undefined ? fraction : fraction.padEnd(places,'0');
  // A server decimal string already carries its rounding; retain all significant digits.
  return `${sign}${grouped}${decimals ? '.' + decimals : ''}`;
}
export function safeChartNumber(value: Metric | undefined): number | null {
  const integer = metricInteger(value);
  return integer !== null && integer <= BigInt(Number.MAX_SAFE_INTEGER) && integer >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(integer) : null;
}
export function formatCompactMetric(value: Metric | undefined): string {
  const safe = safeChartNumber(value);
  return safe === null ? formatMetric(value) : new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(safe);
}
export function sumMetrics(values: (Metric | undefined)[]): Metric {
  let total = BigInt(0);
  for (const value of values) { const n = metricInteger(value); if(n === null) return null; total += n; }
  return total <= BigInt(Number.MAX_SAFE_INTEGER) && total >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(total) : total.toString();
}
export function metricRatio(numerator: Metric | undefined, denominator: Metric | undefined, multiplier = 100, places = 2): string {
  const n = metricInteger(numerator), d = metricInteger(denominator);
  if(n === null || d === null || d <= BigInt(0)) return '—';
  const scale = BigInt(10) ** BigInt(places), signed = n * BigInt(multiplier), a = signed < BigInt(0) ? -signed : signed;
  const rounded = (a * scale * BigInt(2) + d) / (d * BigInt(2));
  const digits = rounded.toString().padStart(places + 1,'0');
  return `${signed < BigInt(0) ? '-' : ''}${places ? digits.slice(0,-places) + '.' + digits.slice(-places) : digits}`;
}
export const percentMetric = (value: Metric | undefined) => { const text = formatMetric(value,2); return text === '—' ? text : `${text}%`; };
export function metricSign(value: Metric | undefined): number {
  const match = value == null ? null : String(value).match(decimalPattern);
  return !match || !/[1-9]/.test(match[2] + (match[3] ?? '')) ? 0 : match[1] ? -1 : 1;
}
export function imageSource(url: string | null | undefined): string {
  return !url ? '' : IS_STAGING_V2 ? `/api/staging/analytics/proxy-image?url=${encodeURIComponent(url)}` : url;
}
