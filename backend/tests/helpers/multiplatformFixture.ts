import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../../src/services/migrations';
import type { DatabaseQuery } from '../../src/config/db';

export async function createFixture() {
  const pg = new PGlite();
  const query = (async (sql: string, params?: unknown[]) => params ? pg.query(sql, params)
    : (await pg.exec(sql)).at(-1) ?? { rows: [] }) as DatabaseQuery;
  await applyMigrations(query);
  const policyVersionId = '10000000-0000-4000-8000-000000000001';
  await query(`INSERT INTO analytics_v2.source_policy_versions
    (id,provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference)
    VALUES($1,'tiktok_rapidapi','legacy_backup','fixture-v1','["import","verify"]','2026-01-01','2026-01-01','fixture only')`, [policyVersionId]);
  await query(`INSERT INTO channels(id,username,display_name,avatar_url,is_verified,created_at)
    VALUES(1,'fixture','Fixture',NULL,false,'2026-01-01T00:00:00Z');
    INSERT INTO videos(id,channel_id,video_id,caption,duration,cover_url,posted_at,created_at) VALUES
    (1,1,'old','Old clip',12,NULL,'2026-01-01T00:00:00Z','2026-01-02T00:00:00Z'),
    (2,1,'recent',NULL,7,NULL,'2026-12-10T18:00:00Z','2026-12-11T00:00:00Z'),
    (3,1,'unknown',NULL,NULL,NULL,NULL,'2026-12-11T00:00:00Z');
    INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date,fetched_at)
    SELECT 1,1000+n,2000+n*5,CASE WHEN n<186 THEN 1 ELSE 3 END,
      '2026-06-08'::date+n,('2026-06-08'::date+n)::timestamp AT TIME ZONE 'Asia/Bangkok'+interval '20 hours'
    FROM generate_series(0,189) n WHERE n<>185;
    INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at)
    SELECT 1,100+n*10,10+n,2,1,NULL,('2026-06-08'::date+n)::timestamp AT TIME ZONE 'Asia/Bangkok'+interval '20 hours'
    FROM generate_series(0,189) n;
    INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at) VALUES
    (1,900,90,2,1,0,'2026-12-13T15:00:00Z'),
    (2,30,3,0,0,0,'2026-12-12T01:00:00Z'),
    (2,60,6,0,0,0,'2026-12-12T15:00:00Z'),
    (3,NULL,NULL,NULL,NULL,NULL,'2026-12-13T15:00:00Z');`);
  return { pg, query, policyVersionId, sourceInstance: 'fixture-instance', backupSha256: 'a'.repeat(64) };
}
