import type { DatabaseQuery } from '../config/db';
import type { StageBinding } from './stagingCollection';
import { productionUrl } from '../services/productionConfig';

export type HostedRole = 'reader' | 'worker';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const hostedAccessBasis = 'youtube_hosted_staging' as const;

export function readHostedYouTubeConfig(env: NodeJS.ProcessEnv, role: HostedRole) {
    if (env.YOUTUBE_SERVICE_MODE !== 'hosted-staging') throw Error('HOSTED_YOUTUBE_MODE_REQUIRED');
    const targetId = env.YOUTUBE_TARGET_ID ?? '';
    if (!uuid.test(targetId)) throw Error('HOSTED_YOUTUBE_INVALID_TARGET');
    const url = new URL((role === 'reader' ? env.YOUTUBE_READER_DATABASE_URL : env.YOUTUBE_WORKER_DATABASE_URL) ?? '');
    const username = role === 'reader' ? 'youtube_preview_reader' : 'youtube_preview_worker';
    const database = url.pathname.slice(1);
    if (url.protocol !== 'postgresql:' || url.username !== username || !url.password || url.search || url.hash ||
        !/^youtube_staging_[a-z0-9_]{1,40}$/.test(database)) throw Error('HOSTED_YOUTUBE_INVALID_DATABASE');
    productionUrl(`https://${url.hostname}`, 'YOUTUBE database host');
    const token = env.YOUTUBE_PREVIEW_API_TOKEN ?? '';
    if (role === 'reader' && !/^[A-Za-z0-9_-]{40,160}$/.test(token)) throw Error('HOSTED_YOUTUBE_INVALID_TOKEN');
    const port = Number(env.YOUTUBE_PREVIEW_API_PORT ?? '5058');
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('HOSTED_YOUTUBE_INVALID_PORT');
    return { role, database, targetId, token, port, pg: {
        host: url.hostname, port: url.port ? Number(url.port) : 5432, user: username, database,
        password: decodeURIComponent(url.password), ssl: { rejectUnauthorized: true, servername: url.hostname },
        max: 1, connectionTimeoutMillis: 7000, statement_timeout: 8000,
    } };
}

export async function verifyHostedYouTubeTarget(query: DatabaseQuery, config: ReturnType<typeof readHostedYouTubeConfig>) {
    const identity = (await query(`SELECT current_database() AS database,current_user AS username,
        (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,
        (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication FROM pg_roles WHERE rolname=current_user) AS elevated`)).rows[0];
    if (identity?.database !== config.database || identity.username !== config.pg.user || identity.tls !== true ||
        identity.elevated !== false) throw Error('HOSTED_YOUTUBE_DATABASE_MISMATCH');

    const result = await query<StageBinding & { policyId: string }>(`SELECT a.workspace_id AS "workspaceId",
        a.id AS "accountId",a.current_handle AS handle,a.platform,p.id AS "policyId"
        FROM analytics_v2.youtube_hosted_target t
        JOIN analytics_v2.platform_accounts a ON a.workspace_id=t.workspace_id AND a.id=t.account_id
        JOIN analytics_v2.workspaces w ON w.id=a.workspace_id
        JOIN analytics_v2.source_policy_versions p ON p.id=t.policy_id
        WHERE t.singleton AND t.target_id=$1 AND t.environment='hosted-staging'
        AND a.platform='youtube' AND a.identity_status='verified' AND a.external_account_id ~ '^UC[A-Za-z0-9_-]{22}$'
        AND a.current_handle IS NOT NULL AND w.timezone='Asia/Bangkok' AND p.provider='yt_dlp' AND p.access_basis=$2
        AND p.allowed_operations ? 'sync' AND p.allowed_operations ? 'display' AND p.retention_days BETWEEN 1 AND 90
        AND p.effective_at<=clock_timestamp() AND p.expires_at>clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM analytics_v2.legacy_mappings l WHERE l.workspace_id=a.workspace_id AND l.entity='channels' AND l.target_id=a.id)
        AND NOT EXISTS (SELECT 1 FROM analytics_v2.writer_ownership o WHERE o.workspace_id=a.workspace_id AND o.account_id=a.id)`,
    [config.targetId, hostedAccessBasis]);
    if (result.rows.length !== 1) throw Error('HOSTED_YOUTUBE_BINDING_NOT_APPROVED');
    return result.rows[0];
}
