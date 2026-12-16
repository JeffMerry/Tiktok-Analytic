import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProductionAccountBinding, ProductionPolicyEvidence, validatePolicyEvidence } from '../src/ops/policyEvidence';

const binding: ProductionAccountBinding = {
  workspaceId: 'de7c4ee4-c378-4a9f-8e7f-de000e7aab2f',
  accountId: 'ffbc4ee4-c378-4a9f-8e7f-de000e7aab2f',
  providerId: 'tiktok_rapidapi', policyVersion: 'aacb4ee4-c378-4a9f-8e7f-de000e7aab2f', accessBasis: 'subscription',
};
const now = new Date('2026-12-16T00:00:00Z');
// Synthetic unit input only: this record must never be used as operational approval.
const approved: ProductionPolicyEvidence = {
  ...binding, status: 'operator-approved', environment: 'production', evidenceKind: 'provider-subscription',
  providerName: 'Unit provider', subscription: 'Unit plan', reference: 'Unit agreement reference', reviewer: 'Unit reviewer',
  approvedAt: '2026-12-15T00:00:00Z', expiresAt: '2026-12-17T00:00:00Z', revoked: false,
  historicalStorage: true, derivedAnalytics: true, display: true, backup: true, disposal: true, quota: true,
  retentionDays: 90, maxHistoryDays: 90, appHistoryDays: 90,
};
const check = (record: unknown) => validatePolicyEvidence(record, binding, now);

test('complete trusted operator record passes at inclusive 90-day history boundary', () => {
  assert.deepEqual(check(approved), { approved: true, blockedBy: [] });
  assert.deepEqual(check({ ...approved, retentionDays: 120, maxHistoryDays: 120, appHistoryDays: 120 }), { approved: true, blockedBy: [] });
});

test('missing records and every required field fail closed without leaking values', () => {
  for (const value of [undefined, null, [], false, 'approval', {}]) assert.equal(check(value).approved, false);
  for (const field of Object.keys(approved)) {
    const record = { ...approved } as Record<string, unknown>;
    delete record[field];
    assert.equal(check(record).approved, false, field);
  }
  const rejected = check({ ...approved, reference: '', subscription: '', reviewer: '' });
  assert.equal(rejected.approved, false);
  assert.equal(JSON.stringify(rejected).includes(binding.workspaceId), false);
});

test('local, test, ephemeral and synthetic evidence cannot approve production', () => {
  for (const environment of ['local', 'staging', 'test', 'unknown']) assert.equal(check({ ...approved, environment }).approved, false);
  for (const evidenceKind of ['ephemeral', 'synthetic', 'test', 'local-profile']) assert.equal(check({ ...approved, evidenceKind }).approved, false);
  for (const status of ['approved', 'unknown', 'revoked', true]) assert.equal(check({ ...approved, status }).approved, false);
  assert.equal(check({ ...approved, revoked: true }).approved, false);
});

test('account, workspace, provider, policy and access basis must match immutable binding', () => {
  for (const field of Object.keys(binding)) assert.equal(check({ ...approved, [field]: 'wrong' }).approved, false, field);
  assert.equal(validatePolicyEvidence({ ...approved, workspaceId: 'local' }, { ...binding, workspaceId: 'local' }, now).approved, false);
});

test('temporary access bases and non-UUID policy versions cannot be promoted by relabeling', () => {
  for (const accessBasis of ['legacy_backup', 'synthetic', 'ephemeral', 'local', 'staging', 'test', 'fixture', 'subscription-fixture', 'local_profile']) {
    const result = validatePolicyEvidence({ ...approved, accessBasis }, { ...binding, accessBasis }, now);
    assert.equal(result.approved, false, accessBasis);
    assert.ok(result.blockedBy.includes('POLICY_ACCESS_BASIS_NOT_PRODUCTION'));
  }
  for (const policyVersion of ['version-1', 'local-policy', '']) {
    assert.equal(validatePolicyEvidence({ ...approved, policyVersion }, { ...binding, policyVersion }, now).approved, false);
  }
  assert.equal(validatePolicyEvidence({ ...approved, accessBasis: 'provider_subscription' }, { ...binding, accessBasis: 'provider_subscription' }, now).approved, true);
});

test('approval and expiry boundaries reject future, expired and malformed records', () => {
  assert.equal(check({ ...approved, approvedAt: now.toISOString() }).approved, true);
  assert.equal(check({ ...approved, expiresAt: now.toISOString() }).approved, false);
  assert.equal(check({ ...approved, approvedAt: '2026-12-16T00:00:00.001Z' }).approved, false);
  assert.equal(check({ ...approved, expiresAt: approved.approvedAt }).approved, false);
  for (const value of ['', 'unknown', 123, '2026-12-17', '2026-02-30T00:00:00Z', '2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z']) {
    assert.equal(check({ ...approved, approvedAt: value }).approved, false);
    assert.equal(check({ ...approved, expiresAt: value }).approved, false);
  }
  assert.equal(validatePolicyEvidence(approved, binding, new Date(NaN)).approved, false);
});

test('every operation requires literal true and retention must cover application history', () => {
  for (const field of ['historicalStorage', 'derivedAnalytics', 'display', 'backup', 'disposal', 'quota']) {
    for (const value of [false, 'true', 1, null]) assert.equal(check({ ...approved, [field]: value }).approved, false);
  }
  for (const field of ['retentionDays', 'maxHistoryDays', 'appHistoryDays']) {
    for (const value of [1, 89, 0, -1, Infinity, NaN, 90.1, '90']) assert.equal(check({ ...approved, [field]: value }).approved, false);
  }
  assert.equal(check({ ...approved, appHistoryDays: 91 }).approved, false);
});
