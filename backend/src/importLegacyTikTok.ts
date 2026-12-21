import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

/**
 * Re-runs the TikTok copy from the original public tables into the social schema.
 * `npm run migrate` already copies everything once. Run this after the new release restarts,
 * to pick up anything the previous process wrote in between. Existing social rows are never changed.
 */
async function importLegacy() {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
    try {
        const counts = `SELECT (SELECT COUNT(*) FROM social.accounts WHERE platform='tiktok')::int AS accounts,
            (SELECT COUNT(*) FROM social.posts p JOIN social.accounts a ON a.id=p.account_id WHERE a.platform='tiktok')::int AS posts,
            (SELECT COUNT(*) FROM social.post_snapshots)::int AS post_snapshots`;
        const before = (await pool.query(counts)).rows[0];
        await pool.query('SELECT social.import_legacy_tiktok()');
        const after = (await pool.query(counts)).rows[0];
        console.table({ before, after });
    } finally { await pool.end(); }
}

importLegacy().catch(() => {
    console.error('Import failed. Check that npm run migrate has been applied and DATABASE_URL is reachable.');
    process.exitCode = 1;
});
