import type {DatabaseQuery} from '../config/db';
import type {QueryResultRow} from 'pg';
import {verifyProductionContext, type ProductionConnection, type ProductionConnector, type ProductionContextConfig} from './productionContext';
import type {ProductionAccountBinding, ProductionPolicyEvidence} from './policyEvidence';
import {normalizeUsername} from '../services/syncConfig';

export interface ProductionWriterApproval {
  status: 'operator-approved'; environment: 'production'; operation: 'tiktok-runtime-write';
  binding: ProductionAccountBinding; instanceIdentity: string; releaseSha: string;
  reviewer: string; approvedAt: string; expiresAt: string; providerRequests: 'reserved-only';
}
export interface ProductionWriterContext {
  readonly kind: 'production-writer'; readonly binding: Readonly<ProductionAccountBinding>;
  readonly releaseSha: string; readonly databaseIdentity: string; readonly username: string;
  /** Trusted store only, serialized on this pinned connection. Never expose as an HTTP SQL API. */
  readonly query: DatabaseQuery;
  assertFresh(): void;
  close(): Promise<void>;
}
const issued = new WeakSet<object>();
export const isProductionWriterContext = (value: unknown): value is ProductionWriterContext =>
  !!value && typeof value === 'object' && issued.has(value);
const fail = (code: string): never => {throw new Error(code);};
function timestamp(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0,19) === value.slice(0,19) ? parsed : NaN;
}

/** Explicit writer authorization, separate from the read-only verifier. No default production connector. */
export async function verifyProductionWriterContext(
  config: ProductionContextConfig, approval: ProductionWriterApproval, connect: ProductionConnector,
): Promise<ProductionWriterContext> {
  if (!config || typeof connect !== 'function') fail('PRODUCTION_WRITER_CONFIG_INVALID');
  const {now, ...rest} = config;
  const c: ProductionContextConfig = {...structuredClone(rest), now};
  const a = structuredClone(approval);
  const fixedTime = now instanceof Date ? now.getTime() : undefined;
  const clock = typeof now === 'function' ? now : fixedTime !== undefined ? () => new Date(fixedTime) : () => new Date();
  let start: number;
  try {start = clock().getTime();} catch {return fail('PRODUCTION_WRITER_CONFIG_INVALID');}
  const keys = ['workspaceId','accountId','providerId','policyVersion','accessBasis'] as const;
  if (!a || a.status !== 'operator-approved' || a.environment !== 'production' || a.operation !== 'tiktok-runtime-write'
    || typeof a.reviewer !== 'string' || !a.reviewer.trim() || a.providerRequests !== 'reserved-only'
    || !a.binding || !c.binding || keys.some(key => a.binding[key] !== c.binding[key])
    || a.instanceIdentity !== c.approval?.target?.instanceIdentity || a.releaseSha !== c.release?.sha
    || !Number.isFinite(start) || !Number.isFinite(timestamp(a.approvedAt)) || timestamp(a.approvedAt) > start
    || !Number.isFinite(timestamp(a.expiresAt)) || timestamp(a.expiresAt) <= start || timestamp(a.expiresAt) <= timestamp(a.approvedAt)) {
    fail('PRODUCTION_WRITER_APPROVAL_REQUIRED');
  }
  const deadline = Math.min(timestamp(a.expiresAt), timestamp(c.approval.expiresAt), timestamp((c.policyEvidence as ProductionPolicyEvidence)?.expiresAt));
  let connection: ProductionConnection | undefined;
  let active = false, closed = false;
  const fresh = () => {
    if (closed) fail('PRODUCTION_WRITER_CLOSED');
    let current: number;
    try {current = clock().getTime();} catch {return fail('PRODUCTION_WRITER_APPROVAL_EXPIRED');}
    if (!Number.isFinite(current) || !Number.isFinite(deadline) || current < start || current >= deadline) fail('PRODUCTION_WRITER_APPROVAL_EXPIRED');
  };
  const binding = Object.freeze({...c.binding});
  const rollback = async () => {
    try {await connection!.query('ROLLBACK');}
    catch {
      closed = true;
      await connection!.close().catch(() => {});
      return fail('PRODUCTION_WRITER_ROLLBACK_FAILED');
    } finally {active = false;}
  };
  try {
    // The read-only context retains its original contract. Its close rolls back verification;
    // this explicit writer factory alone owns the captured transport and final close.
    const verified = await verifyProductionContext(c, async target => {
      connection = await connect(target);
      return {...connection, query: connection.query.bind(connection), close: async () => {}};
    });
    let username: string;
    try {
      const row = (await verified.readOnlyQuery('SELECT current_handle FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2',[binding.workspaceId,binding.accountId])).rows[0];
      username = normalizeUsername(row?.current_handle);
      if (username !== row?.current_handle) fail('PRODUCTION_WRITER_ACCOUNT_INVALID');
    } finally {await verified.close();}
    fresh();
    const checkBinding = async () => {
      const rows = (await connection!.query(`SELECT a.id,a.workspace_id,a.platform,a.source_provider,a.policy_version,a.access_basis,
        a.current_handle,p.retention_days,p.allowed_operations,p.effective_at,p.expires_at,o.provider,o.checkpoint
        FROM analytics_v2.platform_accounts a
        JOIN analytics_v2.source_policy_versions p ON p.id=a.policy_version AND p.provider=a.source_provider AND p.access_basis=a.access_basis
        JOIN analytics_v2.writer_ownership o ON o.workspace_id=a.workspace_id AND o.account_id=a.id
        WHERE a.workspace_id=$1 AND a.id=$2 FOR UPDATE OF o FOR SHARE OF a,p`,[binding.workspaceId,binding.accountId])).rows;
      const row = rows[0];
      if (rows.length !== 1 || row.id !== binding.accountId || row.workspace_id !== binding.workspaceId || row.platform !== 'tiktok'
        || row.source_provider !== binding.providerId || row.policy_version !== binding.policyVersion || row.access_basis !== binding.accessBasis
        || row.current_handle !== username || row.provider !== binding.providerId
        || row.checkpoint?.environment !== 'production' || row.checkpoint?.stage_only !== undefined
        || row.checkpoint?.release_sha !== c.release.sha || row.retention_days !== (c.policyEvidence as ProductionPolicyEvidence).retentionDays
        || row.expires_at == null || new Date(row.expires_at).getTime() !== timestamp((c.policyEvidence as ProductionPolicyEvidence).expiresAt)
        || !Array.isArray(row.allowed_operations) || !['sync','analytics'].every(op => row.allowed_operations.includes(op))
        || !Number.isFinite(new Date(row.effective_at).getTime()) || new Date(row.effective_at).getTime() > clock().getTime()) {
        fail('PRODUCTION_WRITER_BINDING_CHANGED');
      }
      const ledger = (await connection!.query('SELECT version,checksum FROM public.app_schema_migrations ORDER BY version')).rows;
      if (JSON.stringify(ledger) !== JSON.stringify(c.release.migrations)) fail('PRODUCTION_WRITER_MIGRATIONS_CHANGED');
      fresh();
    };
    const query: DatabaseQuery = async <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => {
      if (closed) fail('PRODUCTION_WRITER_CLOSED');
      const command = sql.trim().toUpperCase();
      if (command === 'ROLLBACK') return rollback().then(() => ({rows: []}));
      try {
        fresh();
        if (command === 'BEGIN') {
          if (active) fail('PRODUCTION_WRITER_NESTED_TRANSACTION');
          await connection!.query('BEGIN'); active = true;
          await connection!.query("SET LOCAL lock_timeout='10s'");
          await connection!.query("SET LOCAL statement_timeout='120s'");
          await checkBinding();
          return {rows: []};
        }
        if (command === 'COMMIT') {
          if (!active) fail('PRODUCTION_WRITER_NO_TRANSACTION');
          const result = await connection!.query<T>(sql,params); active = false; return result;
        }
        if (active) {const result = await connection!.query<T>(sql,params); fresh(); return result;}
        if (!/^SELECT\s/i.test(sql.trim()) || /;|--|\/\*/.test(sql)) fail('PRODUCTION_WRITER_TRANSACTION_REQUIRED');
        await connection!.query('BEGIN READ ONLY'); active = true;
        const result = await connection!.query<T>(sql,params); fresh();
        await connection!.query('COMMIT'); active = false; return result;
      } catch (error) {
        if (active) await rollback().catch(() => {});
        if (error instanceof Error && /^PRODUCTION_[A-Z_]+$/.test(error.message)) throw error;
        return fail('PRODUCTION_WRITER_QUERY_FAILED');
      }
    };
    const result: ProductionWriterContext = Object.freeze({kind: 'production-writer' as const, binding,
      releaseSha: c.release.sha, databaseIdentity: verified.databaseIdentity, username, query, assertFresh: fresh,
      close: async () => {
        if (closed) return; closed = true;
        try {if (active) await rollback(); await connection!.close();}
        catch {fail('PRODUCTION_WRITER_CLOSE_FAILED');}
      },
    });
    issued.add(result);
    return result;
  } catch (error) {
    if (connection) {await connection.query('ROLLBACK').catch(() => {}); await connection.close().catch(() => {});}
    if (error instanceof Error && /^PRODUCTION_[A-Z_]+$/.test(error.message)) throw error;
    return fail('PRODUCTION_WRITER_VERIFICATION_FAILED');
  }
}
