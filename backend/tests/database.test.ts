import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { getGrowth } from '../src/services/growth';
import db from '../src/config/db';
import { createDatabase } from './helpers/legacyFixture';

const migration = readFileSync(resolve(__dirname, '../supabase/migrations/20261213000000_align_snapshot_schema.sql'), 'utf8')
    + '\n' + readFileSync(resolve(__dirname, '../supabase/migrations/20261213010000_sync_tracking.sql'), 'utf8')
    + '\n' + readFileSync(resolve(__dirname, '../supabase/migrations/20261213020000_api_rate_limits.sql'), 'utf8');
const legacy = readFileSync(resolve(__dirname, '../supabase/migrations/20260729075440_init_schema.sql'), 'utf8');
const schema = readFileSync(resolve(__dirname, '../schema.sql'), 'utf8');

test('fresh migration matches canonical schema and can be replayed without data loss', async () => {
    const migrated = new PGlite();
    const canonical = new PGlite();
    try {
        await migrated.exec(migration);
        await migrated.exec(migration);
        await canonical.exec(schema);
        const columns = `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position`;
        assert.deepEqual((await migrated.query(columns)).rows, (await canonical.query(columns)).rows);
        await migrated.exec(`
            INSERT INTO channels(id,username) VALUES(1,'current');
            INSERT INTO videos(id,channel_id,video_id) VALUES(1,1,'already-tracked');
            INSERT INTO video_stats(video_id,views) VALUES(1,987);
            INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date)
                VALUES(1,10,20,1,CURRENT_DATE);
        `);
        await migrated.exec(migration);
        assert.deepEqual((await migrated.query('SELECT views FROM video_stats')).rows, [{ views: 987 }]);
        assert.equal((await migrated.query('SELECT * FROM channel_daily_stats')).rows.length, 1);
    } finally { await migrated.close(); await canonical.close(); }
});

test('legacy upgrade preserves channels, daily history, video counters and private insights', async () => {
    const pg = new PGlite();
    try {
        await pg.exec(legacy);
        await pg.exec(`
            INSERT INTO channels(id,username) VALUES(1,'legacy');
            INSERT INTO daily_stats(channel_id,followers_count,likes_count,video_count,record_date)
                VALUES(1,100,200,1,CURRENT_DATE - 10);
            INSERT INTO videos(id,channel_id,tiktok_video_id,caption,views_count,likes_count,posted_at)
                VALUES(1,1,'external-123','original caption',1234,56,NOW() - INTERVAL '30 days');
            INSERT INTO channel_private_insights(channel_id,top_territories,completion_rate)
                VALUES(1,'{"TH":90}',75);
        `);
        await pg.exec(migration);
        await pg.exec(migration);
        assert.equal((await pg.query<{ followers: number }>('SELECT followers FROM channel_daily_stats')).rows[0].followers, 100);
        const videos = await pg.query<{ video_id: string; caption: string }>('SELECT video_id,caption FROM videos');
        assert.deepEqual(videos.rows, [{ video_id: 'external-123', caption: 'original caption' }]);
        assert.deepEqual((await pg.query('SELECT views,likes FROM video_stats')).rows, [{ views: 1234, likes: 56 }]);
        assert.equal((await pg.query('SELECT * FROM channel_insights')).rows.length, 1);
        assert.equal((await pg.query('SELECT * FROM channel_private_insights')).rows.length, 1);
        assert.equal((await pg.query(`SELECT * FROM video_stats WHERE fetched_at < NOW() - INTERVAL '1 day'`)).rows.length, 0);
    } finally { await pg.close(); }
});

test('growth SQL selects recent calendar days and carries only observations already available on each date', async () => {
    const { pg } = await createDatabase();
    try {
        // History is written in the original TikTok tables and read after the social import.
        await pg.exec(`
            INSERT INTO channels(id,username) VALUES(1,'fixture');
            INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date)
                SELECT 1,1000-n,2000-n,2,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date-n
                FROM generate_series(0,99) AS n;
            INSERT INTO videos(id,channel_id,video_id,posted_at)
                VALUES(1,1,'one',NOW()-INTERVAL '120 days'),(2,1,'two',NOW()-INTERVAL '110 days');
            INSERT INTO video_stats(video_id,views,fetched_at)
                SELECT id,views,(((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date-offset_days)::timestamp AT TIME ZONE 'Asia/Bangkok') + elapsed
                FROM (VALUES (1,100,10,INTERVAL '12 hours'), (1,150,1,INTERVAL '12 hours'),
                    (1,160,0,INTERVAL '10 hours'),(1,170,0,INTERVAL '11 hours'),
                    (2,200,2,INTERVAL '12 hours'),(2,220,0,INTERVAL '12 hours')) fixture(id,views,offset_days,elapsed);
            SELECT social.import_legacy_tiktok();
        `);
        const query = (async (sql: string, params?: unknown[]) => pg.query(sql, params)) as typeof db.query;
        for (const days of [7, 30, 90]) {
            const growth = await getGrowth(1, days, query);
            assert.equal(growth.chartData.length, days);
            assert.equal(growth.chartData[0].followers, 1000 - (days - 1));
            assert.equal(growth.chartData.at(-1)?.followers, 1000);
            assert.equal(growth.chartData[0].views, null);
            assert.equal(growth.summary.views.diff, null);
            assert.deepEqual(growth.chartData.slice(-3).map(point => point.views), [300, 350, 390]);
        }
        const twoDays = await getGrowth(1, 2, query);
        assert.equal(twoDays.summary.views.diff, 40);
        assert.equal(twoDays.summary.views.current, 390);
        // A missed channel snapshot is omitted instead of being filled with invented measurements.
        await pg.exec(`DELETE FROM social.account_snapshots WHERE date=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date-1`);
        const missing = await getGrowth(1, 7, query);
        assert.equal(missing.coverage.observedDays, 6);
        assert.equal(missing.summary.followers.diff, 6);
    } finally { await pg.close(); }
});
