import { Router, Request, Response } from 'express';
import db, {type DatabaseQuery} from '../config/db';
import {RateLimiter} from '../services/security';
import { createImageProxyRouter, type KnownImage } from '../services/imageProxy';
import { getGrowth } from '../services/growth';
import { parseDays, reportingDate } from '../services/reporting';
import { getOverview } from '../services/overview';

export function createLegacyAnalyticsRouter(databaseQuery: DatabaseQuery = (text,params)=>db.query(text,params), options: {refreshAllowed?:boolean;cacheMaxAgeSeconds?:number;limiter?:Pick<RateLimiter,'consume'>;boundUsername?:string} = {}) {
const router = Router();
if(options.boundUsername) router.param('username', (_req,res,next,value)=>{if(value!==options.boundUsername){res.status(404).json({status:'Error',message:'ไม่พบช่องในระบบ'});return;}next();});

router.use(createImageProxyRouter(databaseQuery,undefined,options.limiter??new RateLimiter(databaseQuery),undefined,{refreshAllowed:options.refreshAllowed??true,cacheMaxAgeSeconds:options.cacheMaxAgeSeconds,lookup:options.boundUsername?async url=>{
 const result=await databaseQuery<KnownImage>(`SELECT v.video_id,c.username,'video' AS kind FROM videos v JOIN channels c ON c.id=v.channel_id WHERE v.cover_url=$1 AND c.username=$2
 UNION ALL SELECT NULL AS video_id,username,'avatar' AS kind FROM channels WHERE avatar_url=$1 AND username=$2 LIMIT 1`,[url,options.boundUsername]);
 return result.rows[0]??null;
}:undefined}));

router.get('/overview/:username', async (req: Request, res: Response) => {
    let days: number;
    try { days = parseDays(req.query.days); }
    catch (error) { return res.status(400).json({ status: 'Error', message: (error as Error).message }); }
    try {
        const data = await getOverview(String(req.params.username), days, databaseQuery);
        if (!data) return res.status(404).json({ status: 'Error', message: 'ไม่พบช่องในระบบ' });
        res.json({ status: 'Success', data });
    } catch (error) {
        console.error('Overview report failed', error);
        res.status(500).json({ status: 'Error', message: 'ไม่สามารถโหลดรายงานภาพรวมได้' });
    }
});

// Get Overview Statistics GET /api/analytics/channel/:username
router.get('/channel/:username', async (req: Request, res: Response) => {
    let days: number;
    try { days = parseDays(req.query.days); }
    catch (error) { return res.status(400).json({ status: 'Error', message: (error as Error).message }); }
    try {
        const { username } = req.params;

        const channelQuery = `
            SELECT
                c.id, c.username, c.display_name, c.avatar_url, c.is_verified,
                ds.followers, ds.total_likes as likes_count, ds.video_count, ds.record_date
            FROM channels c
            LEFT JOIN channel_daily_stats ds ON c.id = ds.channel_id
            WHERE c.username = $1
            ORDER BY ds.record_date DESC
            LIMIT 1;
        `;
        const channelRes = await databaseQuery(channelQuery, [username]);
        if (channelRes.rows.length === 0) {
            return res.status(404).json({ status: 'Error', message: 'ไม่พบข้อมูลช่องนี้ในระบบ' });
        }
        const channel = channelRes.rows[0];

        const statsQuery = `
            SELECT
                COUNT(v.id) as total_videos_in_db,
                COALESCE(SUM(vs.views), 0) as total_views,
                COALESCE(SUM(vs.likes), 0) as total_likes,
                COALESCE(SUM(vs.comments), 0) as total_comments,
                COALESCE(SUM(vs.shares), 0) as total_shares,
                COALESCE(ROUND(AVG(vs.views), 0), 0) as avg_views,
                COALESCE(ROUND(
                    AVG(
                        CASE WHEN vs.views > 0 
                        THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                        ELSE 0 END
                    ), 2
                ), 0) as avg_engagement_rate
            FROM videos v
            LEFT JOIN LATERAL (
                SELECT views, likes, comments, shares, favorites
                FROM video_stats
                WHERE video_id = v.id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1;
        `;

        const statsRes = await databaseQuery(statsQuery, [channel.id]);
        const videoStats = statsRes.rows[0];

        // Top Performing Video
        const topVideoQuery = `
            SELECT 
                v.video_id as tiktok_video_id, 
                v.caption, 
                v.cover_url, 
                COALESCE(vs.views, 0) as views_count, 
                COALESCE(vs.likes, 0) as likes_count, 
                COALESCE(ROUND(
                    CASE WHEN vs.views > 0 
                    THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                    ELSE 0 END, 2
                ), 0) as engagement_rate, 
                v.posted_at
            FROM videos v
            LEFT JOIN LATERAL (
                SELECT views, likes, comments, shares, favorites
                FROM video_stats
                WHERE video_id = v.id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1
            ORDER BY vs.views DESC NULLS LAST
            LIMIT 1;
        `;
        const topVideoRes = await databaseQuery(topVideoQuery, [channel.id]);

        const growth = await getGrowth(channel.id, days, databaseQuery);
        const followersChange = growth.summary.followers.percent;
        const likesChange = growth.summary.likes.percent;
        const viewsChange = growth.summary.views.percent;
        // Historical engagement has not been aggregated; do not invent a change.
        const engagementChange = null;
        const comparisonText = growth.summary.comparisonText;
        const followersSparkline = growth.chartData.map(p => p.followers);
        const likesSparkline = growth.chartData.map(p => p.likes);
        const viewsSparkline = growth.chartData.map(p => p.views);
        const engagementSparkline: number[] = [];

        res.json({
            status: 'Success',
            data: {
                profile: {
                    id: channel.id,
                    username: channel.username,
                    displayName: channel.display_name,
                    avatarUrl: channel.avatar_url,
                    isVerified: channel.is_verified,
                    followers: Number(channel.followers || 0),
                    likes: Number(channel.likes_count || 0),
                    videoCount: Number(channel.video_count || 0),
                },
                metrics: {
                    totalVideosTracked: Number(videoStats.total_videos_in_db),
                    totalViews: Number(videoStats.total_views),
                    totalLikes: Number(videoStats.total_likes),
                    totalComments: Number(videoStats.total_comments),
                    totalShares: Number(videoStats.total_shares),
                    avgViewsPerVideo: Number(videoStats.avg_views),
                    avgEngagementRate: Number(videoStats.avg_engagement_rate),
                    followersChange,
                    viewsChange,
                    likesChange,
                    engagementChange,
                    comparisonText,
                    followersSparkline,
                    likesSparkline,
                    viewsSparkline,
                    engagementSparkline,
                },
                topVideo: topVideoRes.rows[0] || null
            }
        });
    } catch (error: any) {
        res.status(500).json({ status: 'Error', message: error.message });
    }
});

// Filter, Search และ Pagination GET /api/analytics/videos/:username
router.get('/videos/:username', async (req: Request, res: Response) => {
    try {
        const { username } = req.params;
        const limit = parseInt(req.query.limit as string) || 20;
        const page = parseInt(req.query.page as string) || 1;
        const offset = (page - 1) * limit;

        // Sorting Column Mapping
        const sortByParam = req.query.sortBy as string;
        const sortColumnMap: Record<string, string> = {
            views_count: 'vs.views',
            likes_count: 'vs.likes',
            comments_count: 'vs.comments',
            shares_count: 'vs.shares',
            posted_at: 'v.posted_at'
        };
        const sortBy = sortColumnMap[sortByParam] || 'v.posted_at';
        const order = (req.query.order as string)?.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
        const search = req.query.search ? `%${req.query.search}%` : null;

        const channelRes = await databaseQuery<{ id: number }>('SELECT id FROM channels WHERE username = $1', [username]);
        if (channelRes.rows.length === 0) {
            return res.status(404).json({ status: 'Error', message: 'ไม่พบช่องในระบบนี้' });
        }
        const channelId = channelRes.rows[0].id;

        let videosQuery = `
            SELECT 
                v.video_id as tiktok_video_id, 
                v.caption, 
                v.cover_url, 
                v.duration, 
                COALESCE(vs.views, 0) as views_count, 
                COALESCE(vs.likes, 0) as likes_count, 
                COALESCE(vs.comments, 0) as comments_count, 
                COALESCE(vs.shares, 0) as shares_count, 
                COALESCE(vs.favorites, 0) as favorites_count,
                COALESCE(ROUND(
                    CASE WHEN vs.views > 0 
                    THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                    ELSE 0 END, 2
                ), 0) as engagement_rate, 
                v.posted_at
            FROM videos v
            LEFT JOIN LATERAL (
                SELECT views, likes, comments, shares, favorites
                FROM video_stats
                WHERE video_id = v.id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1
        `;
        const queryParams: any[] = [channelId];

        if (search) {
            queryParams.push(search);
            videosQuery += ` AND v.caption ILIKE $${queryParams.length}`;
        }

        videosQuery += ` ORDER BY ${sortBy} ${order} NULLS LAST LIMIT $${queryParams.length + 1} OFFSET $${queryParams.length + 2}`;
        queryParams.push(limit, offset);

        const videosRes = await databaseQuery(videosQuery, queryParams);

        let countQuery = `SELECT COUNT(id) FROM videos WHERE channel_id = $1`;
        const countParams: any[] = [channelId];
        if (search) {
            countParams.push(search);
            countQuery += ` AND caption ILIKE $2`;
        }
        const countRes = await databaseQuery(countQuery, countParams);
        const totalVideos = parseInt(countRes.rows[0].count);

        res.json({
            status: 'Success',
            pagination: {
                total: totalVideos,
                page,
                limit,
                totalPages: Math.ceil(totalVideos / limit)
            },
            data: videosRes.rows
        });
    } catch (error: any) {
        res.status(500).json({ status: 'Error', message: error.message });
    }
});

// Line Chart GET /api/analytics/trends/:username
router.get('/trends/:username', async (req: Request, res: Response) => {
    try {
        const { username } = req.params;

        const query = `
            SELECT ds.followers as followers_count, ds.total_likes as likes_count, ds.video_count, ds.record_date
            FROM channel_daily_stats ds
            JOIN channels c ON c.id = ds.channel_id
            WHERE c.username = $1
            ORDER BY ds.record_date ASC;
        `;
        const result = await databaseQuery(query, [username]);

        res.json({
            status: 'Success',
            data: result.rows
        });
    } catch (error: any) {
        res.status(500).json({ status: 'Error', message: error.message });
    }
});

// Best Time to Post GET /api/analytics/best-time/:username
router.get('/best-time/:username', async (req: Request, res: Response) => {
    try {
        const { username } = req.params;

        const channelRes = await databaseQuery<{ id: number }>('SELECT id FROM channels WHERE username = $1', [username]);
        if (channelRes.rows.length === 0) {
            return res.status(404).json({ status: 'Error', message: 'ไม่พบช่องนี้ในระบบ' });
        }
        const channelId = channelRes.rows[0].id;

        // 1. ดึงสถิติตามวันในสัปดาห์ (0 = อาทิตย์, 1 = จันทร์, ..., 6 = เสาร์)
        const dayQuery = `
            SELECT 
                EXTRACT(DOW FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok')) as day_index,
                COUNT(v.id) as video_count,
                COALESCE(ROUND(AVG(vs.views), 0), 0) as avg_views,
                COALESCE(ROUND(AVG(vs.likes), 0), 0) as avg_likes,
                COALESCE(ROUND(
                    AVG(
                        CASE WHEN vs.views > 0 
                        THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                        ELSE 0 END
                    ), 2
                ), 0) as avg_engagement
            FROM videos v
            LEFT JOIN LATERAL (
                SELECT views, likes, comments, shares, favorites
                FROM video_stats
                WHERE video_id = v.id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1
            GROUP BY day_index
            ORDER BY day_index ASC;
        `;
        const dayRes = await databaseQuery(dayQuery, [channelId]);

        // 2. ดึงสถิติตามชั่วโมงในวัน (0 - 23 น.)
        const hourQuery = `
            SELECT 
                EXTRACT(HOUR FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok')) as hour_index,
                COUNT(v.id) as video_count,
                COALESCE(ROUND(AVG(vs.views), 0), 0) as avg_views,
                COALESCE(ROUND(AVG(vs.likes), 0), 0) as avg_likes,
                COALESCE(ROUND(
                    AVG(
                        CASE WHEN vs.views > 0 
                        THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                        ELSE 0 END
                    ), 2
                ), 0) as avg_engagement
            FROM videos v
            LEFT JOIN LATERAL (
                SELECT views, likes, comments, shares, favorites
                FROM video_stats
                WHERE video_id = v.id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1
            GROUP BY hour_index
            ORDER BY hour_index ASC;
        `;
        const hourRes = await databaseQuery(hourQuery, [channelId]);

        // 3. ดึงสถิติ Heatmap Matrix (7 วัน x 24 ชั่วโมง)
        const matrixQuery = `
            SELECT 
                EXTRACT(DOW FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok')) as day_index,
                EXTRACT(HOUR FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok')) as hour_index,
                COUNT(v.id) as video_count,
                COALESCE(ROUND(AVG(vs.views), 0), 0) as avg_views,
                COALESCE(ROUND(
                    AVG(
                        CASE WHEN vs.views > 0 
                        THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                        ELSE 0 END
                    ), 2
                ), 0) as avg_engagement
            FROM videos v
            LEFT JOIN LATERAL (
                SELECT views, likes, comments, shares, favorites
                FROM video_stats
                WHERE video_id = v.id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1
            GROUP BY day_index, hour_index;
        `;
        const matrixRes = await databaseQuery(matrixQuery, [channelId]);

        // จัดเรียงวัน จันทร์ -> อาทิตย์ (1, 2, 3, 4, 5, 6, 0)
        const dayOrder = [1, 2, 3, 4, 5, 6, 0];
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dayNamesTH = ['วันอาทิตย์', 'วันจันทร์', 'วันอังคาร', 'วันพุธ', 'วันพฤหัสบดี', 'วันศุกร์', 'วันเสาร์'];
        const dayShortTH = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

        // Map วัน (จันทร์ - อาทิตย์)
        const byDay = dayOrder.map((dayIdx) => {
            const found = dayRes.rows.find((r: any) => Number(r.day_index) === dayIdx);
            return {
                dayIndex: dayIdx,
                dayName: dayNames[dayIdx],
                dayNameTH: dayNamesTH[dayIdx],
                dayShortTH: dayShortTH[dayIdx],
                videoCount: Number(found?.video_count || 0),
                avgViews: Number(found?.avg_views || 0),
                avgLikes: Number(found?.avg_likes || 0),
                avgEngagement: Number(found?.avg_engagement || 0),
            };
        });

        // Map ชั่วโมง (0-23 น.) ให้ครบทั้ง 24 ชั่วโมง
        const byHour = Array.from({ length: 24 }, (_, h) => {
            const found = hourRes.rows.find((r: any) => Number(r.hour_index) === h);
            return {
                hour: h,
                label: `${h.toString().padStart(2, '0')}:00`,
                shortLabel: h.toString().padStart(2, '0'),
                videoCount: Number(found?.video_count || 0),
                avgViews: Number(found?.avg_views || 0),
                avgLikes: Number(found?.avg_likes || 0),
                avgEngagement: Number(found?.avg_engagement || 0),
            };
        });

        // คำนวณหาวันและชั่วโมงที่มียอดวิวเฉลี่ยสูงสุด
        const bestSlot = [...matrixRes.rows].sort((a, b) => Number(b.avg_views) - Number(a.avg_views) || Number(b.video_count) - Number(a.video_count) || Number(a.day_index) - Number(b.day_index) || Number(a.hour_index) - Number(b.hour_index))[0];

        // Map Heatmap Matrix 7 วัน x 24 ชม.
        const maxMatrixViews = Math.max(
            ...matrixRes.rows.map((r: any) => Number(r.avg_views || 0)),
            1
        );

        const heatmap = dayOrder.map((dayIdx) => {
            const hours = Array.from({ length: 24 }, (_, h) => {
                const found = matrixRes.rows.find(
                    (r: any) => Number(r.day_index) === dayIdx && Number(r.hour_index) === h
                );
                const views = Number(found?.avg_views || 0);
                const er = Number(found?.avg_engagement || 0);
                const count = Number(found?.video_count || 0);
                const intensity = views > 0 ? Number((views / maxMatrixViews).toFixed(2)) : 0;

                return {
                    hour: h,
                    label: `${h.toString().padStart(2, '0')}:00`,
                    views,
                    engagement: er,
                    videoCount: count,
                    intensity,
                };
            });

            return {
                dayIndex: dayIdx,
                dayName: dayNames[dayIdx],
                dayNameTH: dayNamesTH[dayIdx],
                dayShortTH: dayShortTH[dayIdx],
                hours,
            };
        });

        res.json({
            status: 'Success',
            data: {
                recommendation: bestSlot ? {
                    bestDay: dayNamesTH[Number(bestSlot.day_index)],
                    bestHour: String(bestSlot.hour_index).padStart(2, '0') + ':00',
                    avgViews: Number(bestSlot.avg_views),
                    avgEngagement: Number(bestSlot.avg_engagement),
                    videoCount: Number(bestSlot.video_count),
                } : null,
                byDay,
                byHour,
                heatmap,
                maxMatrixViews
            }
        });
    } catch (error: any) {
        res.status(500).json({ status: 'Error', message: error.message });
    }
});

// Calendar-day history in the reporting timezone; absent snapshots stay unknown.
router.get('/growth/:username', async (req: Request, res: Response) => {
    let days: number;
    try { days = parseDays(req.query.days); }
    catch (error) { return res.status(400).json({ status: 'Error', message: (error as Error).message }); }
    try {
        const channel = await databaseQuery<{ id: number }>('SELECT id FROM channels WHERE username = $1', [req.params.username]);
        if (!channel.rows.length) return res.status(404).json({ status: 'Error', message: 'ไม่พบช่องในระบบ' });
        res.json({ status: 'Success', data: await getGrowth(channel.rows[0].id, days, databaseQuery) });
    } catch (error) {
        res.status(500).json({ status: 'Error', message: (error as Error).message });
    }
});

//GET /api/analytics/calendar/:username
router.get('/calendar/:username', async (req: Request, res:Response) => {
    try {
        const { username } = req.params;

        //รับค่า year เเละ month จาก query string (ถ้าไม่ส่งมา ให้ใช้ปีเเละเดือนปัจจุบัน)
        const [currentYear, currentMonth] = reportingDate().split('-').map(Number);
        const year = req.query.year === undefined ? currentYear : Number(req.query.year);
        const month = req.query.month === undefined ? currentMonth : Number(req.query.month);
        if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
            return res.status(400).json({ status: 'Error', message: 'Invalid year or month' });
        }

        // ตรวจสอบหา channel_id จาก username
        const channelRes = await databaseQuery<{ id: number}>(
            'SELECT id FROM channels WHERE username = $1',
            [username]
        );
        if (channelRes.rows.length === 0){
            return res.status(404).json({ status: 'Error', message: 'ไม่พบช่องในระบบ'});
        }

        const channelId = channelRes.rows[0].id;

        // Query ดึงคลิปที่ลงในเดือนเเละปีที่ระบุ
        const query = `
            SELECT
                v.id,
                v.video_id,
                v.caption,
                v.cover_url,
                v.duration,
                v.posted_at,
                EXTRACT(DAY FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok'))::int AS post_day,
                TO_CHAR(v.posted_at AT TIME ZONE 'Asia/Bangkok','HH12:MI AM') AS post_time,
                COALESCE(vs.views, 0) AS views,
                COALESCE(vs.likes, 0) AS likes,
                COALESCE(vs.comments, 0) AS comments,
                COALESCE(vs.shares, 0) AS shares,
                COALESCE(ROUND(
                    CASE WHEN vs.views > 0
                    THEN (((vs.likes + vs.comments + vs.shares)::numeric / vs.views) * 100)
                    ELSE 0 END, 2
                ),0) AS engagement_rate
            FROM videos v
            LEFT JOIN LATERAL (
                    SELECT views, likes, comments, shares
                    FROM video_stats
                    WHERE video_id = v.id
                    ORDER BY fetched_at DESC
                    LIMIT 1
            ) vs ON true
            WHERE v.channel_id = $1
              AND EXTRACT(YEAR FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok')) = $2
              AND EXTRACT(MONTH FROM (v.posted_at AT TIME ZONE 'Asia/Bangkok')) = $3
            ORDER BY v.posted_at ASC;
        `;
        
        const videosRes = await databaseQuery(query, [channelId, year, month]);
        const videos = videosRes.rows;

        // Query สรุปจำนวนคลิปและวันที่ลงคลิปของทั้ง 12 เดือนในปีนั้น (สำหรับ Year View)
        const yearStatsRes = await databaseQuery(`
            SELECT 
                EXTRACT(MONTH FROM (posted_at AT TIME ZONE 'Asia/Bangkok'))::int AS month_num,
                COUNT(id)::int AS video_count,
                ARRAY_AGG(DISTINCT EXTRACT(DAY FROM (posted_at AT TIME ZONE 'Asia/Bangkok'))::int) AS active_days
            FROM videos
            WHERE channel_id = $1
              AND EXTRACT(YEAR FROM (posted_at AT TIME ZONE 'Asia/Bangkok')) = $2
            GROUP BY month_num;
        `, [channelId, year]);

        // Map ข้อมูล 12 เดือนให้ครบถ้วน
        const yearMonthlyStats = Array.from({ length: 12 }, (_, i) => {
            const mNum = i + 1;
            const found = yearStatsRes.rows.find((r: any) => r.month_num === mNum);
            return {
                month: mNum,
                videoCount: found ? Number(found.video_count) : 0,
                activeDays: found && found.active_days ? found.active_days : []
            };
        });

        // คำนวณสรุปภาพรวมของเดือนนั้น
        const totalVideos = videos.length;
        const totalViews = videos.reduce((sum, v) => sum + Number(v.views), 0);
        const totalLikes = videos.reduce((sum, v) => sum + Number(v.likes), 0);

        // return to frontend
        res.json({
            status: 'Success',
            data: {
                year,
                month,
                yearMonthlyStats,
                summary: {
                    totalVideos,
                    totalViews,
                    totalLikes
                },
                videos
            }
        });
    } catch (error: any) {
        res.status(500).json({ status: 'Error', message: error.message});
    }
});

return router;
}
export default createLegacyAnalyticsRouter();
