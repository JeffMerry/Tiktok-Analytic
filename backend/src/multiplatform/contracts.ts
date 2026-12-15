export type MetricStatus = 'exact' | 'rounded' | 'hidden' | 'unsupported' | 'not_returned' | 'legacy_unknown';
export type MetricValue = { value: string | null; status: MetricStatus };
export type StageIdentity = { database: string; port: number; backupSha256: string };
export type ImportReport = {
  migrated: Record<string, number>;
  unchanged: Record<string, number>;
  rejected: { entity: string; legacyId: string; reason: string }[];
};

const POSTGRES_BIGINT_MAX = 9223372036854775807n;

/** Preserve legacy uncertainty and pg BIGINT precision; never coerce caller objects. */
export function legacyCounter(value: unknown): MetricValue {
  if (value === null) return { value: null, status: 'legacy_unknown' };
  let decimal: string;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError('Legacy counter must be a nonnegative safe integer');
    }
    decimal = String(value);
  } else if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    decimal = value;
  } else {
    throw new TypeError('Legacy counter must be NULL, a safe integer, or a decimal string');
  }
  const counter = BigInt(decimal);
  if (counter > POSTGRES_BIGINT_MAX) throw new RangeError('Legacy counter exceeds PostgreSQL BIGINT');
  return { value: counter.toString(), status: 'legacy_unknown' };
}
