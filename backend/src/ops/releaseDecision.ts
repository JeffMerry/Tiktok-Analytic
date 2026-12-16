export interface ReleaseEvidence {
  policyApproved: boolean;
  productionTargetApproved: boolean;
  readerReady: boolean;
  artifactAndMigrationsReady: boolean;
  monitoringAndQuotaReady: boolean;
  rollbackCompatible: boolean;
}

export interface ReleaseDecision { ready: boolean; blockedBy: string[] }

const gates = [
  ['policyApproved', 'POLICY_NOT_APPROVED'],
  ['productionTargetApproved', 'TARGET_NOT_APPROVED'],
  ['readerReady', 'READER_NOT_READY'],
  ['artifactAndMigrationsReady', 'RELEASE_NOT_READY'],
  ['monitoringAndQuotaReady', 'MONITORING_NOT_READY'],
  ['rollbackCompatible', 'ROLLBACK_NOT_READY'],
] as const;

export function evaluateReleaseGates(evidence: Partial<ReleaseEvidence>): ReleaseDecision {
  const blockedBy = gates.filter(([field]) => evidence?.[field] !== true).map(([, code]) => code);
  return { ready: blockedBy.length === 0, blockedBy };
}
