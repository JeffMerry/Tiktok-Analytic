import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateReleaseGates, ReleaseEvidence } from '../src/ops/releaseDecision';

const ready: ReleaseEvidence = {
  policyApproved: true, productionTargetApproved: true, readerReady: true,
  artifactAndMigrationsReady: true, monitoringAndQuotaReady: true, rollbackCompatible: true,
};
const codes = ['POLICY_NOT_APPROVED', 'TARGET_NOT_APPROVED', 'READER_NOT_READY', 'RELEASE_NOT_READY', 'MONITORING_NOT_READY', 'ROLLBACK_NOT_READY'];

test('all six gates require explicit approval in stable order', () => {
  assert.deepEqual(evaluateReleaseGates({}), { ready: false, blockedBy: codes });
  assert.deepEqual(evaluateReleaseGates(ready), { ready: true, blockedBy: [] });
  Object.keys(ready).forEach((field, index) => {
    for (const value of [false, undefined, null, 'true', 1, {}, []]) {
      assert.deepEqual(evaluateReleaseGates({ ...ready, [field]: value } as ReleaseEvidence), { ready: false, blockedBy: [codes[index]] });
    }
  });
});
