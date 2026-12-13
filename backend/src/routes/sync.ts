import { Router, Request, Response, RequestHandler } from 'express';
import { syncService } from '../services/syncRuntime';
import { SyncService } from '../services/syncService';
import { normalizeUsername } from '../services/syncConfig';
import { SyncError, SyncMode, SyncSource } from '../services/syncTypes';
import { RateLimiter, rateGuard, readSecurityConfig, requireToken, SecurityConfig } from '../services/security';

export function createSyncRouter(service: Pick<SyncService, 'start' | 'status' | 'config'> = syncService,
    security: SecurityConfig = readSecurityConfig(), limiter: Pick<RateLimiter, 'consume'> = new RateLimiter()) {
    const router = Router();
    const failure = (error: unknown, res: Response) => {
        if (error instanceof SyncError) return res.status(error.code === 'SYNC_BUSY' ? 409 : 503).json({ success: false, code: error.code, message: error.message });
        return res.status(503).json({ success: false, code: 'SYNC_UNAVAILABLE', message: 'ตรวจหรือบันทึกสถานะ sync ไม่สำเร็จ กรุณาตรวจฐานข้อมูลและ migration' });
    };
    const usernameFrom = (req: Request, res: Response) => {
        try { return normalizeUsername(req.params.username ?? req.query.username ?? 'jjayallday'); }
        catch { res.status(400).json({ success: false, message: 'ชื่อช่องไม่ถูกต้อง' }); return null; }
    };
    const execute = (source: SyncSource, mode: SyncMode, compact = false) => async (req: Request, res: Response) => {
        const username = usernameFrom(req, res);
        if (!username) return;
        if (source === 'cron' && service.config.schedulerMode !== 'external') {
            return res.status(409).json({ ok: false, code: 'EXTERNAL_CRON_DISABLED', message: 'เลือก SYNC_SCHEDULER_MODE=external เพื่อใช้ cron ภายนอก' });
        }
        try {
            const result = await service.start(username, source, mode);
            if (compact) return res.status(result.accepted ? 202 : 200).json({ ok: true, accepted: result.accepted, skipped: result.skipped, runId: result.runId });
            res.status(result.accepted ? 202 : 200).json({ success: false, ...result,
                message: result.accepted ? 'เริ่มงานอัปเดตแล้ว กรุณาติดตามผลจากสถานะ sync' : 'อัปเดตอัตโนมัติของวันนี้สำเร็จแล้ว' });
        } catch (error) { failure(error, res); }
    };
    router.get('/sync/:username', rateGuard(limiter, 'sync-status', 120), async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const username = usernameFrom(req, res);
        if (!username) return;
        try { res.json({ success: true, data: await service.status(username) }); }
        catch (error) { failure(error, res); }
    });
    const protect = (kind: 'sync' | 'backfill' | 'cron') => [
        rateGuard(limiter, 'auth-attempts', 30),
        requireToken(kind === 'cron' ? security.cronToken : security.syncToken),
        rateGuard(limiter, kind, kind === 'sync' ? security.syncLimit : kind === 'backfill' ? security.backfillLimit : security.cronLimit,
            3600, () => kind === 'cron' ? security.cronToken : security.syncToken),
    ];
    const externalOnly: RequestHandler = (_req, res, next) => {
        if (service.config.schedulerMode !== 'external') {
            res.status(409).json({ ok: false, code: 'EXTERNAL_CRON_DISABLED', message: 'ปิด cron ภายนอกในโหมดนี้' });
            return;
        }
        next();
    };
    router.get('/track/:username', ...protect('sync'), execute('manual', 'latest'));
    router.post('/track/:username', ...protect('sync'), execute('manual', 'latest'));
    router.get('/backfill/:username', ...protect('backfill'), execute('backfill', 'backfill'));
    router.post('/backfill/:username', ...protect('backfill'), execute('backfill', 'backfill'));
    router.get('/cron/daily-sync', externalOnly, ...protect('cron'), execute('cron', 'rotating', true));
    router.get('/cron/daily-sync/:username', externalOnly, ...protect('cron'), execute('cron', 'rotating', true));
    return router;
}
