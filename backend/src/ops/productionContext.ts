import type { QueryResultRow } from 'pg';
import type { DatabaseQuery } from '../config/db';
import { validatePolicyEvidence, type ProductionAccountBinding, type ProductionPolicyEvidence } from './policyEvidence';

export interface ProductionRelease { sha: string; artifactSha256: string; migrations: { version: string; checksum: string }[] }
export interface ProductionTarget { host: string; port: number; database: string; instanceIdentity: string; tlsRequired: true }
export interface ProductionContextConfig {
  binding: ProductionAccountBinding; policyEvidence: unknown; release: ProductionRelease;
  approval: { status: 'operator-approved'; environment: 'production'; target: ProductionTarget; binding: ProductionAccountBinding; release: ProductionRelease; reviewer: string; approvedAt: string; expiresAt: string };
  now?: Date | (() => Date);
}
/** Trusted adapter must obtain observed facts from the authenticated connection, never copy the approval. No default connector exists. */
export interface ProductionConnection { query: DatabaseQuery; close(): Promise<void>; observed: { host: string; port: number; database: string; instanceIdentity: string; tlsAuthorized: boolean } }
export type ProductionConnector = (target: Readonly<ProductionTarget>) => Promise<ProductionConnection>;
declare const verified: unique symbol;
export interface VerifiedProductionContext { readonly [verified]: true; readonly kind: 'production'; readonly releaseSha: string; readonly databaseIdentity: string; readonly binding: Readonly<ProductionAccountBinding>; readonly readOnlyQuery: DatabaseQuery; close(): Promise<void> }
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v === v.trim();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (code: string): never => { throw new Error(code); };
const bindingValid = (b: any) => object(b) && typeof b.workspaceId === 'string' && uuid.test(b.workspaceId) && typeof b.accountId === 'string' && uuid.test(b.accountId) && b.providerId === 'tiktok_rapidapi' && text(b.policyVersion) && text(b.accessBasis) && !/(?:stage|test|fixture|synthetic|legacy_backup)/i.test(b.accessBasis);
const bindingMatches = (a: ProductionAccountBinding, b: ProductionAccountBinding) => ['workspaceId','accountId','providerId','policyVersion','accessBasis'].every(k => (a as any)[k] === (b as any)[k]);
const releaseValid = (r: any): r is ProductionRelease => object(r) && typeof r.sha === 'string' && /^[a-f0-9]{40}$/.test(r.sha) && typeof r.artifactSha256 === 'string' && /^[a-f0-9]{64}$/.test(r.artifactSha256) && Array.isArray(r.migrations) && r.migrations.length > 0 && r.migrations.every((m: any, i: number) => object(m) && typeof m.version === 'string' && /^\d{14}_[a-zA-Z0-9_-]+\.sql$/.test(m.version) && typeof m.checksum === 'string' && /^[a-f0-9]{64}$/.test(m.checksum) && (!i || r.migrations[i-1].version < m.version));
const releaseMatches = (a: ProductionRelease,b: ProductionRelease) => a.sha === b.sha && a.artifactSha256 === b.artifactSha256 && manifestMatches(a.migrations,b.migrations);
const manifestMatches = (a: ProductionRelease['migrations'],b: ProductionRelease['migrations']) => a.length === b.length && a.every((m,i) => m.version === b[i]?.version && m.checksum === b[i]?.checksum);
const time = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) && new Date(Date.parse(v)).toISOString().slice(0,19) === v.slice(0,19) ? Date.parse(v) : NaN;
function targetValid(t: any): t is ProductionTarget {
  return object(t) && text(t.host) && t.host === t.host.toLowerCase() && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(t.host) && !/(?:localhost|local|stage|staging|test|fixture|example|internal|invalid)/i.test(t.host) && Number.isInteger(t.port) && t.port > 0 && t.port <= 65535 && text(t.database) && /^[a-zA-Z0-9_]+$/.test(t.database) && !/(?:stage|staging|test|fixture)/i.test(t.database) && text(t.instanceIdentity) && t.tlsRequired === true;
}
/** Verification only; this context grants no runtime writer capability. */
export async function verifyProductionContext(input: unknown, connect: ProductionConnector): Promise<VerifiedProductionContext> {
  if (!object(input) || typeof connect !== 'function') fail('PRODUCTION_CONFIG_INVALID');
  const c = input as unknown as ProductionContextConfig;
  const clockSource = c.now;
  let clock: Date;
  try { clock = typeof clockSource === 'function' ? clockSource() : clockSource ?? new Date(); } catch { return fail('PRODUCTION_CONFIG_INVALID'); }
  if (!(clock instanceof Date) || !Number.isFinite(clock.getTime())) fail('PRODUCTION_CONFIG_INVALID');
  const now = new Date(clock.getTime());
  if (!bindingValid(c.binding)) fail('PRODUCTION_BINDING_INVALID');
  const a = c.approval;
  if (!object(a) || a.status !== 'operator-approved' || a.environment !== 'production' || !text(a.reviewer)) fail('PRODUCTION_APPROVAL_INVALID');
  if (!bindingValid(a.binding) || !bindingMatches(c.binding,a.binding)) fail('PRODUCTION_BINDING_MISMATCH');
  if (!targetValid(a.target)) fail('PRODUCTION_TARGET_INVALID');
  let approvedAt: number, expiresAt: number;
  try { approvedAt = time(a.approvedAt); expiresAt = time(a.expiresAt); } catch { fail('PRODUCTION_APPROVAL_TIME_INVALID'); }
  if (!Number.isFinite(approvedAt!) || !Number.isFinite(expiresAt!) || approvedAt! > now.getTime() || expiresAt! <= now.getTime() || expiresAt! <= approvedAt!) fail('PRODUCTION_APPROVAL_TIME_INVALID');
  if (!releaseValid(c.release) || !releaseValid(a.release) || !releaseMatches(c.release,a.release)) fail('PRODUCTION_RELEASE_MISMATCH');
  if (!validatePolicyEvidence(c.policyEvidence,c.binding,now).approved) fail('PRODUCTION_POLICY_INVALID');
  // Snapshot everything before awaiting untrusted asynchronous work.
  const target = Object.freeze({...a.target});
  const binding = Object.freeze({...c.binding});
  const release = structuredClone(c.release);
  const policy = structuredClone(c.policyEvidence) as ProductionPolicyEvidence;
  const deadline = Math.min(expiresAt!, time(policy.expiresAt));
  const currentTime = typeof clockSource === 'function' ? clockSource : clockSource instanceof Date ? () => new Date(now.getTime()) : () => new Date();
  const checkFresh = () => {
    let current: Date;
    try { current = currentTime(); } catch { return fail('PRODUCTION_APPROVAL_EXPIRED'); }
    if (!(current instanceof Date) || !Number.isFinite(current.getTime()) || current.getTime() < now.getTime() || current.getTime() >= deadline) fail('PRODUCTION_APPROVAL_EXPIRED');
  };
  let connection: ProductionConnection | undefined;
  let begun = false;
  try {
    connection = await connect(target);
    checkFresh();
    const o = connection?.observed;
    if (!object(o) || o.host !== target.host || o.port !== target.port || o.database !== target.database || o.instanceIdentity !== target.instanceIdentity || o.tlsAuthorized !== true) fail('PRODUCTION_OBSERVED_TARGET_MISMATCH');
    await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); begun = true;
    const account = (await connection.query('SELECT id,workspace_id,platform,source_provider,policy_version,access_basis FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2',[binding.workspaceId,binding.accountId])).rows;
    const row = account[0];
    if (account.length !== 1 || row.id !== binding.accountId || row.workspace_id !== binding.workspaceId || row.platform !== 'tiktok' || row.source_provider !== binding.providerId || row.policy_version !== binding.policyVersion || row.access_basis !== binding.accessBasis) fail('PRODUCTION_ACCOUNT_MISMATCH');
    const policies = (await connection.query('SELECT id,provider,access_basis,allowed_operations,effective_at,retention_days FROM analytics_v2.source_policy_versions WHERE id=$1 AND provider=$2 AND access_basis=$3',[binding.policyVersion,binding.providerId,binding.accessBasis])).rows;
    const p = policies[0];
    if (policies.length !== 1 || p.effective_at == null || p.id !== binding.policyVersion || p.provider !== binding.providerId || p.access_basis !== binding.accessBasis || !Array.isArray(p.allowed_operations) || !['sync','analytics'].every(op => p.allowed_operations.includes(op)) || !Number.isFinite(new Date(p.effective_at).getTime()) || new Date(p.effective_at).getTime() > now.getTime() || p.retention_days !== policy.retentionDays) fail('PRODUCTION_DATABASE_POLICY_MISMATCH');
    const ledger = (await connection.query('SELECT version,checksum FROM app_schema_migrations ORDER BY applied_at,version')).rows;
    if (!manifestMatches(release.migrations, ledger as ProductionRelease['migrations'])) fail('PRODUCTION_MIGRATIONS_MISMATCH');
    checkFresh();
    let closed = false;
    let pending: Promise<unknown> = Promise.resolve();
    const readOnlyQuery: DatabaseQuery = async <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => {
      if (closed) fail('PRODUCTION_CONTEXT_CLOSED');
      if (typeof sql !== 'string' || !/^\s*SELECT\s/i.test(sql) || /;|--|\/\*/.test(sql)) fail('PRODUCTION_QUERY_NOT_READ_ONLY');
      const result = pending.then(async () => {
        checkFresh();
        let result: { rows: T[] };
        try { result = await connection!.query<T>(sql, params); } catch { return fail('PRODUCTION_READ_FAILED'); }
        checkFresh();
        return result;
      });
      pending = result.catch(() => undefined);
      return result;
    };
    return Object.freeze({kind:'production' as const,releaseSha:release.sha,databaseIdentity:target.instanceIdentity,binding,readOnlyQuery,close:async () => {
      if (closed) return; closed = true;
      await pending;
      let failed = false;
      try { await connection!.query('ROLLBACK'); } catch { failed = true; }
      try { await connection!.close(); } catch { failed = true; }
      if (failed) fail('PRODUCTION_CLOSE_FAILED');
    }}) as VerifiedProductionContext;
  } catch (error) {
    if (connection) { if (begun) { try { await connection.query('ROLLBACK'); } catch {} } try { await connection.close(); } catch {} }
    if (error instanceof Error && /^PRODUCTION_[A-Z_]+$/.test(error.message)) throw error;
    return fail('PRODUCTION_VERIFICATION_FAILED');
  }
}
