export interface ProductionAccountBinding {
  workspaceId: string;
  accountId: string;
  providerId: 'tiktok_rapidapi';
  policyVersion: string;
  accessBasis: string;
}

/** A trusted operator's decision record, never proof of external rights by itself.
 * Load only from operator-controlled release configuration, never a client request.
 */
export interface ProductionPolicyEvidence extends ProductionAccountBinding {
  status: 'operator-approved';
  environment: 'production';
  evidenceKind: 'provider-subscription';
  providerName: string;
  subscription: string;
  reference: string;
  reviewer: string;
  approvedAt: string;
  expiresAt: string;
  revoked: false;
  historicalStorage: true;
  derivedAnalytics: true;
  display: true;
  backup: true;
  disposal: true;
  quota: true;
  retentionDays: number;
  maxHistoryDays: number;
  appHistoryDays: number;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const reservedAccessBasis = /(?:^|[^a-z0-9])(?:legacy_backup|synthetic|ephemeral|local|staging|test|fixture)(?:$|[^a-z0-9])/i;
const days = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const timestamp = (value: unknown): number => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  // Date.parse normalizes impossible dates such as February 30; reject those.
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19) ? parsed : NaN;
};

/** Structural validation only. This function does not obtain or grant provider rights. */
export function validatePolicyEvidence(
  evidence: unknown,
  binding: ProductionAccountBinding,
  now: Date = new Date(),
): { approved: boolean; blockedBy: string[] } {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    return { approved: false, blockedBy: ['POLICY_EVIDENCE_MISSING'] };
  }
  const record = evidence as Record<string, unknown>;
  const blockedBy: string[] = [];
  if (record.status !== 'operator-approved') blockedBy.push('POLICY_STATUS_NOT_APPROVED');
  if (record.environment !== 'production' || record.evidenceKind !== 'provider-subscription') blockedBy.push('POLICY_NOT_PRODUCTION_EVIDENCE');
  if (record.revoked !== false) blockedBy.push('POLICY_REVOKED_OR_UNKNOWN');
  for (const field of ['workspaceId', 'accountId'] as const) {
    if (!text(binding[field]) || !uuid.test(binding[field]) || record[field] !== binding[field]) blockedBy.push(`POLICY_${field === 'workspaceId' ? 'WORKSPACE' : 'ACCOUNT'}_MISMATCH`);
  }
  for (const [field, code] of [['providerId', 'PROVIDER'], ['policyVersion', 'VERSION'], ['accessBasis', 'ACCESS_BASIS']] as const) {
    if (!text(binding[field]) || record[field] !== binding[field] || (field === 'providerId' && binding[field] !== 'tiktok_rapidapi')) blockedBy.push(`POLICY_${code}_MISMATCH`);
  }
  if (!uuid.test(binding.policyVersion)) blockedBy.push('POLICY_VERSION_INVALID');
  if (reservedAccessBasis.test(binding.accessBasis) || (text(record.accessBasis) && reservedAccessBasis.test(record.accessBasis))) blockedBy.push('POLICY_ACCESS_BASIS_NOT_PRODUCTION');
  for (const field of ['providerName', 'subscription', 'reference', 'reviewer'] as const) {
    if (!text(record[field])) blockedBy.push(`POLICY_${field.toUpperCase()}_MISSING`);
  }
  const approvedAt = timestamp(record.approvedAt);
  const expiresAt = timestamp(record.expiresAt);
  const clock = now.getTime();
  if (!Number.isFinite(clock) || !Number.isFinite(approvedAt) || !Number.isFinite(expiresAt) || approvedAt > clock || expiresAt <= approvedAt) blockedBy.push('POLICY_APPROVAL_TIME_INVALID');
  if (Number.isFinite(expiresAt) && expiresAt <= clock) blockedBy.push('POLICY_EXPIRED');
  for (const field of ['historicalStorage', 'derivedAnalytics', 'display', 'backup', 'disposal', 'quota'] as const) {
    if (record[field] !== true) blockedBy.push(`POLICY_${field.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}_NOT_APPROVED`);
  }
  if (!days(record.appHistoryDays) || record.appHistoryDays < 90) blockedBy.push('POLICY_APP_HISTORY_INVALID');
  if (!days(record.retentionDays) || !days(record.appHistoryDays) || record.retentionDays < Math.max(90, record.appHistoryDays)) blockedBy.push('POLICY_RETENTION_INSUFFICIENT');
  if (!days(record.maxHistoryDays) || !days(record.appHistoryDays) || record.maxHistoryDays < Math.max(90, record.appHistoryDays)) blockedBy.push('POLICY_HISTORY_INSUFFICIENT');
  return { approved: blockedBy.length === 0, blockedBy };
}
