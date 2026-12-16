import {evaluateReleaseGates} from './releaseDecision';
import {validatePolicyEvidence,type ProductionAccountBinding} from './policyEvidence';

/** Offline assessment never opens a database or grants a production capability.
 * Future implementation gates cannot be approved by booleans inside a JSON record.
 */
export function assessOfflineRelease(input: unknown, now = new Date()) {
 const record = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string,unknown> : {};
 const binding = record.binding;
 const policy = record.schemaVersion !== 1 ? {approved:false,blockedBy:['RELEASE_RECORD_VERSION_INVALID']}
  : !binding || typeof binding !== 'object' || Array.isArray(binding) ? {approved:false,blockedBy:['POLICY_BINDING_MISSING']}
  : validatePolicyEvidence(record.policyEvidence,binding as ProductionAccountBinding,now);
 const evidence={policyApproved:policy.approved,productionTargetApproved:false,readerReady:false,
  artifactAndMigrationsReady:false,monitoringAndQuotaReady:false,rollbackCompatible:false};
 return {scope:'offline-production-v2' as const,...evaluateReleaseGates(evidence),productionConnectionAttempted:false,
  checks:{policy:{operatorRecordComplete:policy.approved,blockedBy:policy.blockedBy},
   target:{verified:false,reason:'VERIFIED_CONNECTION_REQUIRED'},
   reader:{verified:false,reason:'PRODUCTION_RUNTIME_AND_FRONTEND_ACCESS_REQUIRED'},
   release:{verified:false,reason:'ARTIFACT_AND_MIGRATION_VERIFICATION_REQUIRED'},
   monitoring:{verified:false,reason:'DURABLE_QUOTA_RETENTION_AND_OPERATOR_DRILL_REQUIRED'},
   rollback:{verified:false,reason:'REPRESENTABILITY_AND_CURRENT_SNAPSHOT_DRILL_REQUIRED'}}};
}
