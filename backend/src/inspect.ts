import { Pool } from 'pg';
import dotenv from 'dotenv';
import { getGrowth } from './services/growth';
import { readSyncConfig } from './services/syncConfig';

dotenv.config({ quiet: true });

async function inspect() {
    console.table(['DATABASE_URL', 'RAPIDAPI_HOST', 'RAPIDAPI_KEY'].map(key => ({ key, configured: Boolean(process.env[key]) })));
    if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
    try {
        const client = await pool.connect();
        try {
            await client.query('BEGIN READ ONLY');
            await client.query("SET LOCAL statement_timeout = '15s'");
            const schema = await client.query(`SELECT table_name, column_name, data_type FROM information_schema.columns
                WHERE table_schema='public' AND table_name IN ('channels','channel_daily_stats','daily_stats','videos','video_stats','channel_insights','channel_private_insights','sync_runs','channel_sync_state')
                ORDER BY table_name, ordinal_position`);
            console.table(schema.rows);
            console.log(JSON.stringify({ scheduler: readSyncConfig(), syncSchemaReady: ['sync_runs', 'channel_sync_state'].every(name => schema.rows.some(row => row.table_name === name)) }));
            if (schema.rows.some(row => row.table_name === 'video_stats')) {
                const channels = await client.query('SELECT id FROM channels ORDER BY id LIMIT 1');
                if (channels.rows.length) {
                    for (const days of [7, 30, 90]) {
                        const growth = await getGrowth(channels.rows[0].id, days, client.query.bind(client));
                        console.log(JSON.stringify({ days, coverage: growth.coverage, viewHistoryDays: growth.chartData.filter(point => point.views !== null).length }));
                    }
                }
            }
            await client.query('ROLLBACK');
        } finally { client.release(); }
    } finally { await pool.end(); }
}

inspect().catch(() => { console.error('Read-only inspection failed. No database changes were made.'); process.exitCode = 1; });
