import { Router, type Request, type Response } from 'express';
import type { DatabaseQuery } from '../config/db';
import { requireWorkspaceContext } from '../multiplatform/workspaceContext';
import { createStagingCollectorReader } from '../collectors/stagingReader';

type Reader = ReturnType<typeof createStagingCollectorReader>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class InvalidParameters extends Error {}

function bounded(value: unknown, fallback: number, maximum: number) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > maximum) throw new InvalidParameters();
    return Number(value);
}

function identifier(value: unknown) {
    if (typeof value !== 'string' || !uuid.test(value)) throw new InvalidParameters();
    return value;
}

export function createStagingCollectorsRouter(options: {
    workspaceId: string; token: string; read: <T>(work: (query: DatabaseQuery) => Promise<T>) => Promise<T>; now?: () => Date;
    hostedAccountId?: string;
}) {
    const router = Router();
    router.use(requireWorkspaceContext({ DEFAULT_WORKSPACE_ID: options.workspaceId, SYNC_API_TOKEN: options.token }));
    router.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (req.method !== 'GET') { res.status(405).json({ apiVersion: 2, status: 'Error', code: 'METHOD_NOT_ALLOWED' }); return; }
        next();
    });
    function get(allowed: string[], work: (req: Request, reader: Reader) => Promise<unknown>) {
        return async (req: Request, res: Response) => {
            try {
                if (Object.keys(req.query).some(key => !allowed.includes(key))) throw new InvalidParameters();
                const asOf = options.now?.() ?? new Date();
                const data = await options.read(query => work(req, createStagingCollectorReader(query, options.workspaceId, asOf, options.hostedAccountId)));
                if (data === null) { res.status(404).json({ apiVersion: 2, status: 'Error', code: 'NOT_FOUND' }); return; }
                res.json({ apiVersion: 2, status: 'Success', data });
            } catch (error) {
                res.status(error instanceof InvalidParameters ? 400 : 503).json({
                    apiVersion: 2, status: 'Error', code: error instanceof InvalidParameters ? 'INVALID_PARAMETERS' : 'STAGING_REPORT_UNAVAILABLE',
                });
            }
        };
    }

    router.get('/accounts', get(['platform'], async (req, reader) => {
        const platform = req.query.platform;
        if (platform !== undefined && platform !== 'tiktok' && platform !== 'youtube') throw new InvalidParameters();
        return { accounts: await reader.accounts(platform ?? null) };
    }));
    router.get('/accounts/:accountId/publications', get(['page', 'limit'], (req, reader) =>
        reader.publications(identifier(req.params.accountId), bounded(req.query.page, 1, 1000), bounded(req.query.limit, 10, 30))));
    router.get('/accounts/:accountId/stats', get(['days'], (req, reader) =>
        reader.accountStats(identifier(req.params.accountId), bounded(req.query.days, 7, 91))));
    router.get('/accounts/:accountId/overview', get(['days'], (req, reader) =>
        reader.youtubeOverview(identifier(req.params.accountId), bounded(req.query.days, 7, 90))));
    router.get('/accounts/:accountId/publications/:publicationId/stats', get(['days'], (req, reader) =>
        reader.publicationStats(identifier(req.params.accountId), identifier(req.params.publicationId), bounded(req.query.days, 7, 30))));
    return router;
}
