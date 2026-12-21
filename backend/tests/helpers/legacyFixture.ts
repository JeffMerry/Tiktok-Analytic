import { PGlite } from '@electric-sql/pglite';
import type { Database, DatabaseQuery } from '../../src/config/db';
import { applyMigrations } from '../../src/services/migrations';

/** In-memory PostgreSQL with every migration applied. */
export async function createDatabase() {
    const pg = new PGlite();
    // Match node-postgres simple-query behaviour for multi-statement SQL; PGlite.query prepares one statement.
    const query = (async (sql: string, params?: unknown[]) => params
        ? pg.query(sql, params)
        : (await pg.exec(sql)).at(-1) ?? { rows: [] }) as DatabaseQuery;
    const database: Database = { query, transaction: work => pg.transaction(tx => work(((sql, params) => tx.query(sql, params)) as DatabaseQuery)) };
    await applyMigrations(query);
    return { pg, query, database };
}

/**
 * Deterministic TikTok history in the pre-2026-12-21 public tables.
 * It covers gaps, intraday samples, unknown counters, a sample taken before posting,
 * clips without a posting time and a second channel that must never leak into the first.
 */
export const legacyFixtureSql = `
INSERT INTO channels(id,username,display_name,avatar_url,is_verified,created_at) VALUES
 (1,'fixture','Fixture','https://p16.tiktokcdn.com/avatar.jpg',true,'2026-01-01T00:00:00Z'),
 (2,'other','Other',NULL,false,'2026-03-01T00:00:00Z');

INSERT INTO videos(id,channel_id,video_id,caption,duration,cover_url,posted_at,created_at) VALUES
 (1,1,'old','Old clip',12,'https://p16.tiktokcdn.com/old.jpg','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z'),
 (2,1,'recent',NULL,7,NULL,'2026-12-10T18:00:00Z','2026-12-11T00:00:00Z'),
 (3,1,'unknown',NULL,NULL,NULL,NULL,'2026-12-11T00:00:00Z'),
 (4,1,'dance','Dance challenge',30,NULL,'2026-11-05T12:30:00Z','2026-11-06T00:00:00Z'),
 (5,1,'morning','Morning vlog',45,NULL,'2026-12-01T01:15:00Z','2026-12-01T02:00:00Z'),
 (6,1,'prepost','Scheduled clip',20,NULL,'2026-12-05T13:00:00Z','2026-12-05T00:00:00Z'),
 (7,1,'nostats','No stats yet',15,NULL,'2026-12-13T05:00:00Z','2026-12-13T06:00:00Z'),
 (8,2,'elsewhere','Other channel',10,NULL,'2026-12-01T05:00:00Z','2026-12-01T06:00:00Z');

INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date,fetched_at)
SELECT 1,1000+n,2000+n*5,CASE WHEN n<150 THEN 2 WHEN n<176 THEN 4 ELSE 6 END,
  '2026-06-08'::date+n,('2026-06-08'::date+n)::timestamp AT TIME ZONE 'Asia/Bangkok'+interval '20 hours'
FROM generate_series(0,188) n WHERE n NOT IN (100,185);
INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date,fetched_at) VALUES
 (2,50,60,1,'2026-12-12','2026-12-12T13:00:00Z'),(2,55,70,1,'2026-12-13','2026-12-13T13:00:00Z');

-- One sample per Bangkok evening for the oldest clip.
INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at)
SELECT 1,100+n*10,10+n,2,1,NULL,('2026-06-08'::date+n)::timestamp AT TIME ZONE 'Asia/Bangkok'+interval '20 hours'
FROM generate_series(0,188) n;
INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at)
SELECT 4,500+n*40,50+n*4,5+n,2+n,1,('2026-11-05'::date+n)::timestamp AT TIME ZONE 'Asia/Bangkok'+interval '21 hours'
FROM generate_series(0,38) n WHERE n NOT IN (10,20);
INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at)
SELECT 5,200+n*25,20+n,1,0,0,('2026-12-01'::date+n)::timestamp AT TIME ZONE 'Asia/Bangkok'+interval '20 hours'
FROM generate_series(0,12) n;
INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at) VALUES
 -- Intraday samples: the latest of each Bangkok date wins; one sample is just after Bangkok midnight.
 (1,900,90,2,1,0,'2026-12-13T15:00:00Z'),
 (1,2000,95,2,1,0,'2026-12-13T16:30:00Z'),
 (2,30,3,0,0,0,'2026-12-12T01:00:00Z'),
 (2,60,6,0,0,0,'2026-12-12T15:00:00Z'),
 (2,75,7,1,0,0,'2026-12-13T02:00:00Z'),
 (2,80,8,1,0,0,'2026-12-13T09:00:00Z'),
 (3,NULL,NULL,NULL,NULL,NULL,'2026-12-13T15:00:00Z'),
 -- A sample stored before the clip was posted.
 (6,999,99,9,9,9,'2026-12-05T10:00:00Z'),
 (6,10,1,0,0,0,'2026-12-05T14:00:00Z'),
 (6,40,4,1,1,0,'2026-12-12T13:00:00Z'),
 (6,55,5,1,1,0,'2026-12-13T13:00:00Z'),
 (8,70,7,0,0,0,'2026-12-12T13:00:00Z'),
 (8,90,9,0,0,0,'2026-12-13T13:00:00Z');
`;

export async function seedLegacy(query: DatabaseQuery) {
    await query(legacyFixtureSql);
}
