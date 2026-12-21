import { spawn } from 'node:child_process';
import { type Cooldown, noCooldown } from '../services/cooldown';
import { normalizeUsername } from '../services/syncConfig';
import { SyncError, type AccountProfile, type Collector, type PostPage, type PostSnapshot } from '../services/syncTypes';

/**
 * TikTok without RapidAPI, from two public sources that need no key and no login:
 * - the creator embed page (https://www.tiktok.com/embed/@handle), which TikTok serves for embedding
 *   a profile on other websites: followers and total likes;
 * - yt-dlp listing the profile's clips: per-clip views, likes, comments, shares and saves.
 * TikTok shows views, likes, followers and total likes rounded (342.1K, 1.1M), so those counters are
 * stored rounded and marked with extra.rounded. Comments, shares and saves are exact.
 * Nothing here works around TikTok's bot protection: a blocked request fails the run instead.
 */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type FetchText = (url: string) => Promise<{ status: number; text: string }>;
export type RunYtDlp = (args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;

const MAX_CLIPS = 3000;
/** Clips listed every day; about 3 TikTok page requests. The rest is listed once a week (cursor FULL). */
export const RECENT_CLIPS = 90;
const FULL = 'full';
const MAX_OUTPUT = 64 * 1024 * 1024;
const ROUNDED = ['views', 'likes'];

function counter(value: unknown): number | null {
    if (value === undefined || value === null || value === '') return null;
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0) throw new SyncError('INVALID_UPSTREAM_DATA', 'ข้อมูลตัวเลขจาก TikTok อ่านไม่ได้');
    return number;
}

const defaultFetch: FetchText = async url => {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    return { status: response.status, text: await response.text() };
};

export function defaultYtDlp(executable = process.env.YTDLP_PATH || 'yt-dlp', timeoutMs = 10 * 60 * 1000): RunYtDlp {
    return args => new Promise((resolve, reject) => {
        const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let stdout = '', stderr = '', size = 0;
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.stdout.setEncoding('utf8').on('data', chunk => {
            size += chunk.length;
            if (size > MAX_OUTPUT) child.kill('SIGKILL'); else stdout += chunk;
        });
        child.stderr.setEncoding('utf8').on('data', chunk => { if (stderr.length < 20000) stderr += chunk; });
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
}

/** The profile JSON TikTok embeds in the creator embed page. */
export function parseCreatorEmbed(html: string, handle: string): AccountProfile {
    const match = /<script[^>]*id="__FRONTITY_CONNECT_STATE__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    if (!match) throw new SyncError('UPSTREAM_REJECTED', 'TikTok ไม่ส่งข้อมูลโปรไฟล์ (หน้า embed เปลี่ยนรูปแบบหรือถูกบล็อก)');
    let user: Json | undefined;
    try { user = JSON.parse(match[1])?.source?.data?.[`/embed/@${handle}`]?.userInfo; }
    catch { throw new SyncError('INVALID_UPSTREAM_DATA', 'ข้อมูลโปรไฟล์จาก TikTok อ่านไม่ได้'); }
    if (!user || typeof user.uniqueId !== 'string') throw new SyncError('ACCOUNT_NOT_FOUND', 'ไม่พบช่อง TikTok นี้');
    if (normalizeUsername(user.uniqueId) !== handle) throw new SyncError('USERNAME_CHANGED', 'ชื่อช่องเปลี่ยนไป โปรดใช้ชื่อช่องปัจจุบัน');
    return {
        handle,
        platformId: typeof user.id === 'string' && /^\d{1,30}$/.test(user.id) ? user.id : null,
        displayName: typeof user.nickname === 'string' ? user.nickname : null,
        avatarUrl: typeof user.avatarThumbUrl === 'string' && user.avatarThumbUrl.startsWith('https://') ? user.avatarThumbUrl : null,
        isVerified: user.verified === true,
        followers: counter(user.followerCount),
        likes: counter(user.heartCount),
        postsCount: null, // Not in the embed; yt-dlp's listing is the clip count.
        extra: { rounded: ['followers', 'likes'], source: 'tiktok_embed' },
    };
}

/** One clip from yt-dlp's --flat-playlist output. */
export function parseListedClip(entry: Json, handle: string): PostSnapshot {
    const id = String(entry.id ?? '');
    const timestamp = counter(entry.timestamp);
    if (!/^\d{8,30}$/.test(id)) throw new SyncError('INVALID_UPSTREAM_DATA', 'รหัสคลิปจาก TikTok ไม่ถูกต้อง');
    const cover = Array.isArray(entry.thumbnails) ? entry.thumbnails.find((t: Json) => t?.id === 'cover')?.url ?? entry.thumbnails[0]?.url : undefined;
    return {
        postId: id,
        format: 'video',
        caption: typeof entry.title === 'string' ? entry.title : typeof entry.description === 'string' ? entry.description : null,
        url: `https://www.tiktok.com/@${handle}/video/${id}`,
        thumbnailUrl: typeof cover === 'string' && cover.startsWith('https://') ? cover : null,
        duration: counter(entry.duration),
        publishedAt: timestamp === null ? null : new Date(timestamp * 1000),
        views: counter(entry.view_count),
        likes: counter(entry.like_count),
        comments: counter(entry.comment_count),
        shares: counter(entry.repost_count),
        saves: counter(entry.save_count),
        extra: { rounded: ROUNDED, source: 'yt-dlp' },
    };
}

/** yt-dlp waits this long between TikTok page requests; a new value is drawn for every listing. */
export const SLEEP_SECONDS = { min: 4, max: 8 };

export class TikTokPublicCollector implements Collector {
    constructor(private fetchText: FetchText = defaultFetch, private ytDlp: RunYtDlp = defaultYtDlp(),
        private cooldown: Cooldown = noCooldown, private random: () => number = Math.random) {}

    /** Every TikTok call goes through here: nothing is sent while resting, and a 429 starts or extends the rest. */
    private async guarded<T>(work: () => Promise<T>): Promise<T> {
        await this.cooldown.assertOpen();
        try {
            const result = await work();
            await this.cooldown.succeeded();
            return result;
        } catch (error) {
            if (error instanceof SyncError && error.code === 'UPSTREAM_RATE_LIMIT') {
                const until = await this.cooldown.blocked();
                throw new SyncError('UPSTREAM_RATE_LIMIT', `TikTok จำกัดความถี่ ระบบจะพักถึง ${until.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })}`);
            }
            throw error;
        }
    }

    async profile(handle: string): Promise<AccountProfile> {
        return this.guarded(() => this.readProfile(handle));
    }

    private async readProfile(handle: string): Promise<AccountProfile> {
        let response: { status: number; text: string };
        try { response = await this.fetchText(`https://www.tiktok.com/embed/@${encodeURIComponent(handle)}`); }
        catch { throw new SyncError('UPSTREAM_UNAVAILABLE', 'เชื่อมต่อ TikTok ไม่สำเร็จ'); }
        if (response.status === 429) throw new SyncError('UPSTREAM_RATE_LIMIT', 'TikTok จำกัดความถี่ กรุณาลองใหม่ภายหลัง');
        if (response.status === 404) throw new SyncError('ACCOUNT_NOT_FOUND', 'ไม่พบช่อง TikTok นี้');
        if (response.status !== 200) throw new SyncError('UPSTREAM_UNAVAILABLE', 'TikTok ตอบกลับผิดปกติ');
        return parseCreatorEmbed(response.text, handle);
    }

    /**
     * yt-dlp has no resumable cursor. Cursor '0' lists the newest RECENT_CLIPS clips; when there may be more,
     * the next cursor is FULL, which lists the whole profile. The sync engine reaches FULL only when the older
     * scan is due (TIKTOK_PUBLIC_FULL_SCAN_HOURS), so a long listing that TikTok rate-limits never blocks the daily one.
     */
    async posts(handle: string, cursor: string): Promise<PostPage> {
        if (cursor !== '0' && cursor !== FULL) return { posts: [], nextCursor: null };
        return this.guarded(() => this.list(handle, cursor));
    }

    private async list(handle: string, cursor: string): Promise<PostPage> {
        const limit = cursor === FULL ? MAX_CLIPS : RECENT_CLIPS;
        let result: Awaited<ReturnType<RunYtDlp>>;
        try {
            const sleep = (SLEEP_SECONDS.min + this.random() * (SLEEP_SECONDS.max - SLEEP_SECONDS.min)).toFixed(1);
            result = await this.ytDlp(['--flat-playlist', '-J', '--no-warnings', '--sleep-requests', sleep,
                '--playlist-end', String(limit), `https://www.tiktok.com/@${handle}`]);
        } catch { throw new SyncError('UPSTREAM_UNAVAILABLE', 'เรียก yt-dlp ไม่ได้ ตรวจว่าติดตั้งแล้วหรือตั้ง YTDLP_PATH'); }
        if (/HTTP Error 429|Too Many Requests/i.test(result.stderr)) throw new SyncError('UPSTREAM_RATE_LIMIT', 'TikTok จำกัดความถี่ กรุณาลองใหม่ภายหลัง');
        if (result.code !== 0) throw new SyncError('UPSTREAM_UNAVAILABLE', 'yt-dlp ดึงรายการคลิปไม่สำเร็จ ลองอัปเดต yt-dlp');
        let listing: Json;
        try { listing = JSON.parse(result.stdout); }
        catch { throw new SyncError('INVALID_UPSTREAM_DATA', 'yt-dlp ส่งข้อมูลที่อ่านไม่ได้'); }
        if (!Array.isArray(listing.entries)) throw new SyncError('INVALID_UPSTREAM_DATA', 'yt-dlp ไม่ส่งรายการคลิป');
        const posts = listing.entries.filter((entry: unknown) => entry && typeof entry === 'object').map((entry: Json) => parseListedClip(entry, handle));
        return { posts, nextCursor: cursor === '0' && listing.entries.length >= RECENT_CLIPS ? FULL : null };
    }
}
